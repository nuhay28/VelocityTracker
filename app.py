import os
import shutil
import subprocess
import tarfile
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
NODE_VERSION = "v22.24.0"
NODE_DIR = Path(f"/tmp/node-{NODE_VERSION}-linux-x64")
NODE_TAR = Path("/tmp/node22.tar.xz")
NODE_URL = f"https://nodejs.org/dist/{NODE_VERSION}/node-{NODE_VERSION}-linux-x64.tar.xz"


def ensure_node22() -> str:
    existing = shutil.which("node")
    if existing:
        try:
            major = int(
                subprocess.check_output([existing, "-v"], text=True)
                .strip()
                .lstrip("v")
                .split(".")[0]
            )
            if major >= 22:
                return existing
        except Exception:
            pass

    node_bin = NODE_DIR / "bin" / "node"
    if not node_bin.exists():
        print(f"Downloading Node {NODE_VERSION} LTS...")
        urllib.request.urlretrieve(NODE_URL, NODE_TAR)
        with tarfile.open(NODE_TAR, "r:xz") as tf:
            tf.extractall("/tmp")
        NODE_TAR.unlink(missing_ok=True)

    bin_dir = str(NODE_DIR / "bin")
    os.environ["PATH"] = f"{bin_dir}:{os.environ.get('PATH', '')}"
    return str(node_bin)


def main() -> None:
    os.chdir(ROOT_DIR)
    node_bin = ensure_node22()
    npm_bin = str(Path(node_bin).with_name("npm"))

    os.environ.setdefault("PORT", "7860")
    os.environ.setdefault("NODE_ENV", "production")
    (ROOT_DIR / "data" / "runtime").mkdir(parents=True, exist_ok=True)
    (ROOT_DIR / "uploads").mkdir(parents=True, exist_ok=True)

    if not (ROOT_DIR / "node_modules").is_dir():
        print("Installing backend dependencies...")
        subprocess.check_call([npm_bin, "ci", "--include=dev"], cwd=ROOT_DIR)

    if not (ROOT_DIR / "dist" / "main.js").is_file():
        print("Building NestJS production bundle...")
        subprocess.check_call([npm_bin, "run", "build"], cwd=ROOT_DIR)

    print(f"Starting VelocityTrack NestJS API on 0.0.0.0:{os.environ['PORT']}...")
    os.execvpe(node_bin, [node_bin, str(ROOT_DIR / "dist" / "main.js")], os.environ)


if __name__ == "__main__":
    main()
