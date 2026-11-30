"""Prepare and verify an offline AIMS Python runtime for Linux x86_64."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import zipfile


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def requirements_digest(path):
    contents = path.read_text(encoding="utf-8-sig")
    return hashlib.sha256(contents.encode("utf-8")).hexdigest()


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def pins(path):
    result = {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.partition("#")[0].strip()
        if not line:
            continue
        if not re.fullmatch(r"[A-Za-z0-9_.-]+==[A-Za-z0-9_.+-]+", line):
            raise ValueError(f"{path.name} must contain exact package pins.")
        name, version = line.split("==")
        result[re.sub(r"[-_.]+", "-", name).lower()] = version
    return result


def prepare(args):
    required = pins(args.requirements)
    locked = pins(args.lock)
    if required.items() - locked.items():
        raise ValueError("The platform lock does not match the release requirements.")
    args.bundle.mkdir()
    wheels = args.bundle / "wheels"
    wheels.mkdir()
    # Resolve the Linux wheels on the build workstation. The lock includes dependencies.
    targets = []
    for minor in range(args.glibc_minor, 16, -1):
        targets.extend(("--platform", f"manylinux_2_{minor}_x86_64"))
    targets.extend(("--platform", "manylinux2014_x86_64", "--platform", "manylinux2010_x86_64",
                    "--platform", "manylinux1_x86_64"))
    run(sys.executable, "-m", "pip", "download", "--no-cache-dir", "--disable-pip-version-check",
        "--only-binary=:all:", "--no-deps", "--python-version", args.python_version,
        "--implementation", "cp", *targets, "--dest", wheels, "-r", args.lock)
    wheel_hashes = {}
    expanded_bytes = 0
    for wheel in sorted(wheels.glob("*.whl")):
        name, version, *_ = wheel.name.split("-")
        name = re.sub(r"[-_.]+", "-", name).lower()
        if locked.get(name) != version or name in wheel_hashes:
            raise ValueError(f"Unexpected wheel for {name}.")
        wheel_hashes[name] = digest(wheel)
        with zipfile.ZipFile(wheel) as archive:
            expanded_bytes += sum(info.file_size for info in archive.infolist())
    if locked.keys() != wheel_hashes.keys():
        raise ValueError("Some pinned packages have no wheel.")
    (args.bundle / "install.txt").write_text(
        "".join(f"{name}=={version} --hash=sha256:{wheel_hashes[name]}\n"
                for name, version in sorted(locked.items())), encoding="ascii"
    )
    (args.bundle / "runtime.json").write_text(json.dumps({
        "requirements_sha256": requirements_digest(args.requirements),
        "python_version": args.python_version,
        "expanded_bytes": expanded_bytes,
    }, indent=2), encoding="ascii")
    print(f"Prepared {len(wheel_hashes)} hashed Linux wheels.")


def install(args):
    bundle = args.bundle.resolve()
    metadata = json.loads((bundle / "runtime.json").read_text(encoding="ascii"))
    if metadata["requirements_sha256"] != requirements_digest(args.requirements):
        raise ValueError("The wheel bundle belongs to a different requirements file.")
    py_version = f"{sys.version_info.major}.{sys.version_info.minor}"
    if sys.platform != "linux" or platform.machine() != "x86_64" or py_version != metadata["python_version"]:
        raise ValueError("The runtime must match the bundle's Linux architecture and Python version.")
    pip_args = ["-m", "pip", "install", "--no-index", "--no-cache-dir",
                "--disable-pip-version-check", "--no-deps", "--require-hashes",
                "--find-links", bundle / "wheels", "-r", bundle / "install.txt"]
    if args.verify_only:
        run(sys.executable, *pip_args, "--dry-run", "--ignore-installed")
        print("Wheels verified against this host without installing packages.")
        return

    target = args.venv.absolute()
    if target.exists() or target.is_symlink():
        raise ValueError("Select a new path for the staged runtime.")
    # Leave room for operating-system and database activity during preparation.
    reserve = args.reserve_mib * 1024 ** 2
    if shutil.disk_usage(target.parent).free < metadata["expanded_bytes"] + reserve:
        raise ValueError("Insufficient staging disk space for the runtime and requested reserve.")
    target.mkdir(mode=0o700)
    try:
        run(sys.executable, "-m", "venv", target)
        python = target / "bin" / "python"
        run(python, *pip_args, "--no-compile")
        run(python, "-m", "pip", "check")
    except (OSError, subprocess.CalledProcessError):
        shutil.rmtree(target)
        raise
    print(f"Offline runtime ready at {target}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(required=True)
    build = subcommands.add_parser("prepare")
    build.add_argument("--requirements", type=Path, required=True)
    build.add_argument("--lock", type=Path, required=True)
    build.add_argument("--bundle", type=Path, required=True)
    build.add_argument("--python-version", default="3.14")
    build.add_argument("--glibc-minor", type=int, default=43)
    build.set_defaults(action=prepare)
    stage = subcommands.add_parser("install")
    stage.add_argument("--requirements", type=Path, required=True)
    stage.add_argument("--bundle", type=Path, required=True)
    target = stage.add_mutually_exclusive_group(required=True)
    target.add_argument("--verify-only", action="store_true")
    target.add_argument("--venv", type=Path)
    stage.add_argument("--reserve-mib", type=int, default=256)
    stage.set_defaults(action=install)
    args = parser.parse_args()
    try:
        args.action(args)
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
