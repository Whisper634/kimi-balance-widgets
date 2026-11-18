"""从 Kimi 桌面端本地存储里取当前登录令牌。

背景：refresh_token 是一次性的（用一次就作废并签发新的），Kimi.app 和自动化脚本
共用同一条令牌链会互相踢。最稳的读法是直接读 App 自己的 leveldb 里的 access_token
（App 会自己续期），脚本只读不刷，零冲突。

纯标准库实现，不依赖 cramjam/Pillow 等第三方包：
- LevelDB .ldb：footer -> index block -> data blocks，块压缩是 raw snappy，自己解；
- LevelDB .log：32KB 分块 + 32 位 crc + 长度 + 类型 的记录流，重组成 WriteBatch 再取键值。
"""

import glob
import json
import os
import struct
import time

# 默认读给自动化脚本专用的那个 Chrome 配置目录（与 Kimi App、日常 Chrome 都隔离）。
# 换路径用环境变量 KIMI_TOKEN_DB 覆盖，例如指向 Kimi App 自己的存储：
#   KIMI_TOKEN_DB="$HOME/Library/Application Support/kimi-desktop/Local Storage/leveldb"
CHROME_PROFILE = os.path.expanduser(
    "~/Library/Application Support/dsh-kimi-browser")
LEVELDB = os.environ.get(
    "KIMI_TOKEN_DB",
    os.path.join(CHROME_PROFILE, "Default", "Local Storage", "leveldb"))
ORIGIN = "https://www.kimi.com"
KEY_PREFIX = "_" + ORIGIN + "\x00\x01"

# ---------- raw snappy ----------


def _snappy_len(data, i):
    shift = 0
    result = 0
    while True:
        byte = data[i]
        i += 1
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result, i
        shift += 7


def snappy_raw_decompress(data):
    """解 raw snappy block（LevelDB 用的就是这种，不带 stream 头）。"""
    dst_len, i = _snappy_len(data, 0)
    out = bytearray()
    n = len(data)
    while i < n:
        tag = data[i]
        i += 1
        kind = tag & 3
        if kind == 0:  # 字面量
            ln = tag >> 2
            if ln < 60:
                ln += 1
            else:
                extra = ln - 59
                ln = int.from_bytes(data[i:i + extra], "little") + 1
                i += extra
            out += data[i:i + ln]
            i += ln
        elif kind == 1:  # 复制，1 字节偏移
            ln = 4 + ((tag >> 2) & 7)
            off = ((tag >> 5) << 8) | data[i]
            i += 1
            start = len(out) - off
            for k in range(ln):
                out.append(out[start + k])
        elif kind == 2:  # 复制，2 字节偏移
            ln = 1 + (tag >> 2)
            off = int.from_bytes(data[i:i + 2], "little")
            i += 2
            start = len(out) - off
            for k in range(ln):
                out.append(out[start + k])
        else:  # 复制，4 字节偏移
            ln = 1 + (tag >> 2)
            off = int.from_bytes(data[i:i + 4], "little")
            i += 4
            start = len(out) - off
            for k in range(ln):
                out.append(out[start + k])
    if dst_len and len(out) != dst_len:
        return bytes(out)
    return bytes(out)


# ---------- leveldb 读表 ----------


def _varint(buf, i):
    result = 0
    shift = 0
    while True:
        byte = buf[i]
        i += 1
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result, i
        shift += 7


def _block_entries(block):
    if len(block) < 4:
        return []
    num_restarts = struct.unpack("<I", block[-4:])[0]
    limit = len(block) - 4 - 4 * num_restarts
    out = []
    i = 0
    last = b""
    while i < limit:
        shared, i = _varint(block, i)
        non_shared, i = _varint(block, i)
        vlen, i = _varint(block, i)
        if i + non_shared + vlen > len(block):
            break
        key = last[:shared] + block[i:i + non_shared]
        i += non_shared
        val = block[i:i + vlen]
        i += vlen
        out.append((key, val))
        last = key
    return out


def _read_block(data, off, size):
    blk = data[off:off + size]
    if off + size >= len(data):
        return blk
    ctype = data[off + size]
    if ctype == 1:
        return snappy_raw_decompress(blk)
    return blk


def table_entries(path):
    data = open(path, "rb").read()
    if len(data) < 48:
        return []
    foot = data[-48:]
    _, i = _varint(foot, 0)
    _, i = _varint(foot, i)
    idx_off, i = _varint(foot, i)
    idx_size, i = _varint(foot, i)
    index = _read_block(data, idx_off, idx_size)
    entries = []
    for _, v in _block_entries(index):
        off, j = _varint(v, 0)
        size, j = _varint(v, j)
        entries.extend(_block_entries(_read_block(data, off, size)))
    return entries


# ---------- leveldb 日志（未合并的新写入） ----------

_LOG_BLOCK = 32768


def _log_records(raw):
    """把 .log 的 32KB 分块记录流还原成 payload 列表。"""
    out = []
    pieces = []
    for base in range(0, len(raw), _LOG_BLOCK):
        block = raw[base:base + _LOG_BLOCK]
        pos = 0
        while pos + 7 <= len(block):
            length = struct.unpack("<H", block[pos + 4:pos + 6])[0]
            rtype = block[pos + 6]
            body = block[pos + 7:pos + 7 + length]
            pos += 7 + length
            if rtype == 1:
                out.append(body)
                pieces = []
            elif rtype == 2:
                pieces = [body]
            elif rtype == 3:
                pieces.append(body)
            elif rtype == 4:
                pieces.append(body)
                out.append(b"".join(pieces))
                pieces = []
    return out


def log_entries(path):
    raw = open(path, "rb").read()
    entries = []
    for payload in _log_records(raw):
        if len(payload) < 12:
            continue
        seq = struct.unpack("<Q", payload[:8])[0]
        count = struct.unpack("<I", payload[8:12])[0]
        i = 12
        for k in range(count):
            if i >= len(payload):
                break
            tag = payload[i]
            i += 1
            klen, i = _varint(payload, i)
            key = payload[i:i + klen]
            i += klen
            if tag == 1:
                vlen, i = _varint(payload, i)
                val = payload[i:i + vlen]
                i += vlen
                entries.append((seq - count + k + 1, key, val))
            elif tag == 0:
                entries.append((seq - count + k + 1, key, b""))
    return entries


def all_entries():
    """返回 [(排序键, 键, 值)]，排序键可跨文件比较：文件 mtime 为主、记录序号为辅。"""
    base = LEVELDB
    pairs = []
    for path in sorted(glob.glob(base + "/*"), key=os.path.getmtime):
        mtime = os.path.getmtime(path)
        try:
            if path.endswith(".ldb"):
                for key, val in table_entries(path):
                    pairs.append(((mtime, 0), key, val))
            elif path.endswith(".log"):
                for seq, key, val in log_entries(path):
                    pairs.append(((mtime, seq), key, val))
        except Exception:
            continue
    return pairs


def _decode(key):
    return key.decode("utf-8", "ignore")


def newest_value(name):
    """取 www.kimi.com 名下指定键名的最新值（键后面可能还挂着二进制序号）。"""
    best = None
    best_rank = None
    for rank, key, val in all_entries():
        try:
            full = _decode(key)
        except Exception:
            continue
        if not full.startswith(KEY_PREFIX) or not val:
            continue
        tail = full[len(KEY_PREFIX):]
        if not tail.startswith(name):
            continue
        if best_rank is None or rank >= best_rank:
            best_rank = rank
            best = val
    return best


def _text(val):
    text = val.decode("utf-8", "ignore").strip()
    # Chrome/Electron 的 localStorage 值前面会带 1 字节类型标记（0x00 字符串 / 0x01 带引号字符串）
    text = text.lstrip("\x00\x01").strip()
    if text.startswith('"') and text.endswith('"'):
        try:
            text = json.loads(text)
        except Exception:
            text = text.strip('"')
    return text


def jwt_exp(token):
    """从 JWT 的 payload 里取 exp（秒）。取不到返回 None。"""
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        import base64
        obj = json.loads(base64.urlsafe_b64decode(payload))
        exp = obj.get("exp")
        return float(exp) if exp else None
    except Exception:
        return None


def app_tokens():
    """返回 {"access": str, "refresh": str, "access_exp": epoch|null}。"""
    out = {"access": "", "refresh": "", "access_exp": None}
    raw = newest_value("access_token")
    if raw:
        out["access"] = _text(raw)
        out["access_exp"] = jwt_exp(out["access"])
    raw = newest_value("refresh_token")
    if raw:
        out["refresh"] = _text(raw)
    return out


def fresh_access_token(skew=60):
    """App 里现成的 access_token 还够用就返回，否则空串。"""
    t = app_tokens()
    acc = t.get("access") or ""
    if not acc:
        return ""
    exp = t.get("access_exp")
    if exp and exp - time.time() < skew:
        return ""
    return acc


if __name__ == "__main__":
    t = app_tokens()
    left = None if not t["access_exp"] else int(t["access_exp"] - time.time())
    print("leveldb:", LEVELDB)
    print("access 长度", len(t["access"]), "| 剩余秒", left)
    print("refresh 长度", len(t["refresh"]))
    import sys
    if "--print-refresh" in sys.argv and t["refresh"]:
        print(t["refresh"])
