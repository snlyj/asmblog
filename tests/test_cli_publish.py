"""Exercise CLI publishing using an isolated site and only synthetic content."""
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import tempfile


BINARY = Path(os.environ.get("ASMBLOG_BIN", Path(__file__).resolve().parents[1] / "asmblog")).resolve()


def test_cli_publish():
    with tempfile.TemporaryDirectory(prefix="asmblog-publish-") as work:
        site = Path(work) / "site"

        def run(*args, success=True):
            res = subprocess.run([BINARY, *args], capture_output=True, timeout=15)
            assert (res.returncode == 0) == success, (args, res.returncode, res.stderr)
            return res

        run("init", site)
        config = site / "config.ini"
        custom = config.read_bytes().replace(b"My AsmBlog", b"My edited site")
        config.write_bytes(custom)
        run("init", site)
        assert config.read_bytes() == custom

        run("new", "sample", "Original title", "-d", site)
        note = site / "content/posts/sample.md"
        note.write_text(note.read_text() + "\nUnique editor changes\n")
        original = note.read_bytes()
        run("new", "sample", "Different title", "-d", site, success=False)
        assert note.read_bytes() == original

        output = site / "dist"
        output.mkdir()
        run("build", "-d", site)
        page = output / "post/sample/index.html"
        assert page.is_file()
        note.write_bytes(original.replace(b"draft: false", b"draft: true"))
        run("build", "-d", site)
        assert not page.exists()
        note.write_bytes(original)
        run("build", "-d", site)
        assert page.is_file()
        note.unlink()

        # The optional JSON source exists but cannot be read as a regular file.
        # Any output already generated in the new staging tree must be discarded.
        invalid_gallery = site / "content/gallery.json"
        invalid_gallery.mkdir()
        run("build", "-d", site, success=False)
        assert page.is_file()
        invalid_gallery.rmdir()
        invalid_gallery.write_text(json.dumps([{"title": "local filename", "note": "public credit"}]))
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(run, "build", "-d", site) for _ in range(2)]
            for future in futures:
                future.result()
        assert not page.exists()
        assert json.loads((output / "gallery.json").read_text()) == [{"note": "public credit"}]
        assert not list(site.glob(".asmblog-stage-*"))

        for target in (site, site / "content", config):
            run("build", "-d", site, "-o", target, success=False)
            assert config.read_bytes() == custom
        link = site / "export-link"
        link.symlink_to(output, target_is_directory=True)
        run("build", "-d", site, "-o", link, success=False)
        assert link.is_symlink()

        # Legacy exports lack a marker. Preserve supplementary files on migration.
        (output / ".asmblog-generated-v1").unlink()
        (output / "legacy-note").write_text("preserve me")
        run("build", "-d", site)
        previous, = site.glob(".asmblog-stage-*")
        assert (previous / "legacy-note").read_text() == "preserve me"
        assert not (output / "legacy-note").exists()
        print("[PASS] Exclusive creation, scaffold preservation, staged publish, rollback, migration and concurrent builds")


if __name__ == "__main__":
    test_cli_publish()
