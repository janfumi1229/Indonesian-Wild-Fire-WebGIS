# build_docs.py: copy the website from HW6/image/src/ into docs/ for GitHub Pages, then check it.
#   python scripts/build_docs.py
# HW6/image/src/ is the only place to edit. docs/ is generated: it is deleted and rebuilt each time.
import os
import re
import shutil
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SRC = os.path.join(ROOT, "HW6", "image", "src")
DOCS = os.path.join(ROOT, "docs")

# only what the website loads; old HW6 files in src/data/ stay out of the published folder
INCLUDE = [
    "index.html", "css", "js", "lib",
    "data/fires", "data/buildings", "data/roads", "data/population",
    "data/facilities.geojson", "data/coverage.geojson", "data/provinces.geojson", "data/roads.geojson",
    "data/landcover.json", "data/landcover.png",
]
MAX_FILE_MB = 50          # GitHub warns above 50 MB and refuses files above 100 MB
MAX_SITE_MB = 1000        # GitHub Pages limit for a published site


def main():
    missing = [p for p in INCLUDE if not os.path.exists(os.path.join(SRC, p))]
    if missing:
        sys.exit("Missing in src/ (run scripts/build_data.py first?): " + ", ".join(missing))
    if os.path.exists(DOCS):
        if os.listdir(DOCS) and not os.path.exists(os.path.join(DOCS, ".nojekyll")):
            sys.exit("docs/ exists but was not made by this script (no .nojekyll). Move it away first.")
        shutil.rmtree(DOCS)
    os.makedirs(DOCS)
    open(os.path.join(DOCS, ".nojekyll"), "w").close()     # serve the files as they are
    for p in INCLUDE:
        src, dst = os.path.join(SRC, p), os.path.join(DOCS, p)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        if os.path.isdir(src):
            shutil.copytree(src, dst, ignore=shutil.ignore_patterns("*.aux.xml", "__pycache__"))
        else:
            shutil.copy2(src, dst)

    problems, files, total, largest = [], 0, 0, ("", 0)
    bad_text = re.compile(r"localhost|127\.0\.0\.1|file://|[A-Za-z]:\\\\?Users|\.php\b")
    for folder, _, names in os.walk(DOCS):
        for name in names:
            path = os.path.join(folder, name)
            rel = os.path.relpath(path, DOCS).replace("\\", "/")
            size = os.path.getsize(path)
            files += 1
            total += size
            if size > largest[1]:
                largest = (rel, size)
            if size > MAX_FILE_MB * 1024 * 1024:
                problems.append("file over %d MB: %s" % (MAX_FILE_MB, rel))
            if size < 1024:
                with open(path, "rb") as f:
                    if f.read().startswith(b"version https://git-lfs"):
                        problems.append("Git LFS pointer: " + rel)
            own_text = rel == "index.html" or rel.startswith(("js/", "css/"))
            if own_text:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
                hit = bad_text.search(text)
                if hit:
                    problems.append("local or server-only reference in %s: %s" % (rel, hit.group(0)))

    # every src= / href= in index.html must exist with exactly this capitalisation
    with open(os.path.join(DOCS, "index.html"), encoding="utf-8") as f:
        html = f.read()
    for ref in re.findall(r'(?:src|href)="(\./[^"]+)"', html):
        parts, cur = ref[2:].split("/"), DOCS
        for part in parts:
            if not os.path.isdir(cur) or part not in os.listdir(cur):
                problems.append("broken or wrongly capitalised path in index.html: " + ref)
                break
            cur = os.path.join(cur, part)
    if re.search(r'(?:src|href)="/(?!/)', html):
        problems.append("root-absolute path in index.html (breaks under /<repository>/)")
    if total > MAX_SITE_MB * 1024 * 1024:
        problems.append("site is over %d MB" % MAX_SITE_MB)

    print("docs/: %d files, %.0f MB, largest %s (%.1f MB)" % (files, total / 2**20, largest[0], largest[1] / 2**20))
    if problems:
        print("\n".join("PROBLEM: " + p for p in problems))
        sys.exit(1)
    print("All deployment checks passed.")


if __name__ == "__main__":
    main()
