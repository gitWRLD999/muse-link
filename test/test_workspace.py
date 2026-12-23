import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("wsl_files", Path(__file__).resolve().parents[1] / "scripts/wsl-files.py")
ws = importlib.util.module_from_spec(spec)
if os.name == 'posix':
    spec.loader.exec_module(ws)


@unittest.skipUnless(os.name == "posix", "Run Linux helper tests under WSL or Linux")
class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "space & unicode"
        self.root.mkdir()
        (self.root/"ok.md").write_text("αβExample", encoding="utf8")

    def call(self, tool, write=False, **args):
        return ws.handle(dict(tool="wsl_"+tool, root=str(self.root), args=args, writable=write))

    def test_pages(self):
        chunk = self.call('read', path="ok.md", limit=3)
        self.assertEqual((chunk["text"],chunk["next"],chunk["sha256"]),("α",2,None))
        self.assertEqual(self.call("read",path="ok.md",offset=chunk["next"])["text"],"βExample")
        self.assertEqual(self.call("tail",path="ok.md",limit=7)["text"],"Example")
        self.assertEqual(self.call("list")["total"],1)
        self.assertEqual(self.call("search",query="βEx")["matches"][0]["line"],1)

    def test_edits(self):
        path="file with spaces"
        with self.assertRaises(ValueError):
            self.call("write",path=path,expected="new",text="never")
        first=self.call("write",True,path=path,expected="new",text="ok")
        with self.assertRaises(FileExistsError):
            self.call("write",True,path=path,expected="new",text="never")
        (self.root/path).chmod(0o750)
        self.call("write",True,path=path,expected=first["sha256"],text="saved")
        self.assertEqual((self.root/path).stat().st_mode & 0o777,0o750)
        with self.assertRaises(ValueError):
            self.call("write",True,path=path,expected=first["sha256"],text="stale")
        self.assertEqual((self.root/path).read_text(),"saved")

    def test_boundaries(self):
        (self.root/".env").write_text("private")
        (self.root/"shortcut").symlink_to(self.root.parent)
        (self.root/"link").symlink_to(self.root/".env")
        os.link(self.root/".env",self.root/"alias")
        for p in ["../bad","/etc/hosts","file.local.json",".env","shortcut/out","link","alias","a\\b"]:
            with self.subTest(p=p), self.assertRaises((OSError,ValueError)):
                self.call("read",path=p)
        with self.assertRaises((OSError,ValueError)):
            self.call('write',True,path='shortcut/out',text='data',expected='new')
        self.assertFalse((self.root.parent/'out').exists())
        self.assertEqual(self.call('search',query='private')["matches"],[])

    def test_images_and_limits(self):
        (self.root/'sample.png').write_bytes(b"\x89PNG\r\n\x1a\n\0")
        self.assertEqual(self.call("image",path="sample.png")["mimeType"],"image/png")
        with self.assertRaises(ValueError):
            self.call("image",path="ok.md")
        with self.assertRaises(ValueError):
            self.call("read",path="ok.md",limit=10**7)
