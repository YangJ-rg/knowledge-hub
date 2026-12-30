"""Run the default public registry installer from a source checkout."""

import os
from pathlib import Path
import sys


def main():
    installer = Path(__file__).resolve().parent / "registry-rc3" / "prepare.py"
    os.execv(sys.executable, [sys.executable, str(installer), *sys.argv[1:]])


if __name__ == "__main__":
    main()
