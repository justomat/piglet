#!/usr/bin/env python3
"""MCP entry point for sleepkit.recall_mcp. Runs from any working directory."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from sleepkit.recall_mcp import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
