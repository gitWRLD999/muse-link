"""One request per invocation, in the configured Linux user's context."""
import base64
import contextlib
import fcntl
import hashlib
import json
import os
import re
import secrets
import stat
import sys
from pathlib import Path

LIMIT = 256 * 1024
BLOCK = {".git", ".ssh", ".aws", ".gnupg", ".secrets", ".config", ".netrc",
         ".npmrc", ".docker", "node_modules", "__pycache__", "_state_backup"}
DENY = re.compile(r"(^\.env($|\.)|\.local\.|\.key$|\.p(em|12|fx)$|^id_(rsa|ed25519)|^(?:auth|cookies?|tokens?|credentials|secrets?|passwords?)(\.|$))", re.I)
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def valid(name):
    return (name not in BLOCK and name not in ("", ".", "..")
            and not DENY.search(name) and not re.search(r"[\\/\x00-\x1f]", name))


def parts(path):
    if path == ".":
        return []
    if not isinstance(path, str) or len(path) > 2048 or not all(map(valid, path.split("/"))):
        raise ValueError("Use a permitted workspace-relative path")
    return path.split("/")


@contextlib.contextmanager
def directory(root, names):
    fd = os.open(root, DIR_FLAGS)
    try:
        for part in names:
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def regular(parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
        os.close(fd)
        raise ValueError("Only single-link regular files are supported")
    return os.fdopen(fd, "rb")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def number(args, key, default, lo, hi):
    n = args.get(key, default)
    if type(n) is not int or not lo <= n <= hi:
        raise ValueError("Invalid " + key)
    return n


def replace(parent, name, args):
    data = args["text"].encode("utf-8")
    if len(data) > LIMIT or b"\0" in data:
        raise ValueError("Expected at most 256 KiB of text")
    # Serialize other Muse Link writers, including separate broker instances.
    fcntl.flock(parent, fcntl.LOCK_EX)
    expected = args["expected"]
    mode = 0o600
    tmp = ".muse-link-" + secrets.token_hex(12)
    fd = os.open(tmp, os.O_WRONLY | os.O_EXCL | os.O_CREAT, mode, dir_fd=parent)
    try:
        with os.fdopen(fd, "wb") as w:
            w.write(data)
            w.flush()
            os.fsync(w.fileno())
        if expected == "new":
            os.link(tmp, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        else:
            with regular(parent, name) as f:
                old = f.read(LIMIT + 1)
                if len(old) > LIMIT or b"\0" in old or sha(old) != expected:
                    raise ValueError("Version conflict or file too large, read again")
                old.decode("utf-8")
                st = os.fstat(f.fileno())
                if st.st_uid != os.getuid():
                    raise ValueError("File owner mismatch")
                mode = st.st_mode & 0o777
                os.chmod(tmp, mode, dir_fd=parent)
                current = os.stat(name, dir_fd=parent, follow_symlinks=False)
                if not os.path.samestat(st, current) or current.st_mtime_ns != st.st_mtime_ns:
                    raise ValueError("File changed during edit")
                os.replace(tmp, name, src_dir_fd=parent, dst_dir_fd=parent)
        os.fsync(parent)
        return {"bytes": len(data), "sha256": sha(data)}
    finally:
        try:
            os.unlink(tmp, dir_fd=parent)
        except FileNotFoundError:
            pass



def search(root, names, args):
    query = args.get("query")
    if not isinstance(query, str) or not 1 <= len(query.strip()) <= 200:
        raise ValueError("Expected a literal query of 1 to 200 characters")
    limit = number(args, "limit", 30, 1, 100)
    hits = []
    scanned = used = 0
    stack = [names]
    while stack:
        here = stack.pop()
        with directory(root, here) as parent:
            for name in sorted(os.listdir(parent)):
                if not valid(name):
                    continue
                scanned += 1
                if scanned > 10000:
                    return dict(matches=hits, truncated=True)
                try:
                    s = os.stat(name, dir_fd=parent, follow_symlinks=False)
                    if stat.S_ISDIR(s.st_mode):
                        if len(here) < len(names) + 8 and name not in {"artifacts", "_archive", "data", "scratch"}:
                            stack.append(here + [name])
                        continue
                    if not stat.S_ISREG(s.st_mode) or s.st_size > LIMIT or s.st_nlink != 1:
                        continue
                    if used + s.st_size > 16 * 1024 * 1024:
                        return dict(matches=hits, truncated=True)
                    with regular(parent, name) as f:
                        data = f.read(LIMIT)
                    used += len(data)
                    if b"\0" in data:
                        continue
                    for i, line in enumerate(data.decode("utf-8").splitlines(), 1):
                        at = line.find(query)
                        if at >= 0:
                            hits.append(dict(path="/".join(here+[name]), line=i, text=line[max(0, at-70):at+230]))
                            if len(hits) == limit:
                                return dict(matches=hits, truncated=True)
                except (UnicodeError, OSError):
                    continue
    return dict(matches=hits, truncated=False)

def handle(req):
    root = Path(req["root"])
    if os.geteuid() == 0 and __name__ == "__main__":
        raise ValueError("Select a non-root WSL user")
    if not root.is_absolute() or str(root) == "/" or root.resolve(strict=True) != root:
        raise ValueError("Set a real, absolute workspace root")
    args, tool = req["args"], req["tool"]
    path = args.get("path", ".")
    names = parts(path)
    if tool == "wsl_search":
        return search(root, names, args)
    if tool == "wsl_list":
        with directory(root, names) as folder:
            items = []
            for name in sorted(os.listdir(folder)):
                if not valid(name):
                    continue
                try:
                    s = os.stat(name, dir_fd=folder, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if stat.S_ISDIR(s.st_mode):
                    items.append({"name": name, "kind": "directory"})
                elif stat.S_ISREG(s.st_mode) and s.st_nlink == 1:
                    items.append({"name": name, "kind": "file", "bytes": s.st_size})
            offset = number(args, "offset", 0, 0, 10**9)
            end = offset + number(args, "limit", 100, 1, 500)
            return {"path": path, "items": items[offset:end], "total": len(items),
                    "next": end if end < len(items) else None}
    if not names:
        raise ValueError("Select a file")
    with directory(root, names[:-1]) as parent:
        if tool == "wsl_write":
            if req.get("writable") is not True:
                raise ValueError("Writes disabled")
            return replace(parent, names[-1], args)
        with regular(parent, names[-1]) as f:
            size = os.fstat(f.fileno()).st_size
            if tool == "wsl_image":
                if size > 5 * 1024 * 1024:
                    raise ValueError("Image exceeds 5 MiB")
                b = f.read(5 * 1024 * 1024 + 1)
                if len(b) != size:
                    raise ValueError("Image changed")
                for magic, mime in [(b"\x89PNG\r\n\x1a\n", "image/png"), (b"\xff\xd8\xff", "image/jpeg")]:
                    if b.startswith(magic):
                        return {"type": "image", "data": base64.b64encode(b).decode(), "mimeType": mime}
                raise ValueError("Expected PNG or JPEG")
            if tool not in ("wsl_read", "wsl_tail"):
                raise ValueError("Unknown or disabled tool")
            limit = number(args, "limit", 32768, 1, LIMIT)
            offset = max(0, size - limit) if tool == "wsl_tail" else number(args, "offset", 0, 0, size)
            f.seek(offset)
            b = f.read(limit)
            if b"\0" in b:
                raise ValueError("Expected text")
            end = offset + len(b)
            if end < size:
                import codecs
                decoder = codecs.getincrementaldecoder("utf-8")("replace")
                text = decoder.decode(b)
                if not text and b:
                    raise ValueError("Increase limit to include full UTF-8 character")
                end -= len(decoder.getstate()[0])
            else:
                text = b.decode("utf-8", "replace")
            return {"path": path, "bytes": size, "offset": offset, "text": text,
                    "next": end if end < size else None,
                    "sha256": sha(b) if offset == 0 and len(b) == size else None}


if __name__ == "__main__":
    try:
        print(json.dumps(handle(json.load(sys.stdin))))
    except (ValueError, OSError, KeyError, TypeError, AttributeError) as e:
        print(json.dumps({"error": e.strerror if isinstance(e, OSError) else
                          str(e) if type(e) is ValueError else "Invalid request or encoding"}))
