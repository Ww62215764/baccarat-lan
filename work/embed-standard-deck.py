import os
import base64
from pathlib import Path


root = Path(os.environ.get('BACCARAT_VISUALS',Path.home()/'.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5'))
fragment = root / "macao-baccarat-standard-deck.html"
content = fragment.read_text(encoding="utf-8")
if "  function drawDeckFace(" in content:
    start = content.index("  function drawDeckFace(")
    end = content.index("  function showHands(", start)
    content = content[:start] + content[end:]
atlas = base64.b64encode(Path(__file__).with_name("standard-deck-lossless.webp").read_bytes()).decode("ascii")
catalog = Path(__file__).with_name("standard-deck-catalog.json").read_text(encoding="utf-8")
content = content.replace("__STANDARD_DECK_ATLAS__", "data:image/webp;base64," + atlas)
content = content.replace("'__STANDARD_DECK_CATALOG__'", catalog)
assert len(content.encode("utf-8")) < 1_000_000
fragment.write_text(content,encoding="utf-8")
