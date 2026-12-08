from pathlib import Path
import os
from deck_assets import deck_art


work = Path(__file__).resolve().parent
visuals = Path(os.environ.get('BACCARAT_VISUALS',work))
shell = (work / "mobile-squeeze-shell.html").read_text(encoding="utf8")
physics = (work / "mobile-squeeze-physics.js").read_text(encoding="utf8")
practice = (work / "mobile-squeeze-practice.js").read_text(encoding="utf8")


art = deck_art()
artwork_functions = (work / "mobile-squeeze-deck.js").read_text(encoding="utf8")
rendering = (work / "mobile-squeeze-render.js").read_text(encoding="utf8")
prefix = """<script>
(() => {
  const root = document.getElementById('squeeze-lab');
  const get = selector => root.querySelector(selector);
  const rank = card => card.slice(0,-1);
  const suitNames = {'♠':'黑桃','♥':'紅桃','♦':'方塊','♣':'梅花'};
"""
fragment = shell + "\n" + prefix + art + artwork_functions + rendering + physics + practice + "\n})();\n</script>\n"
assert len(fragment.encode("utf8")) < 1_000_000
(visuals / "mobile-squeeze-lab.html").write_text(fragment,encoding="utf8")

site = work / "sites/mobile-squeeze/dist/index.html"
if site.exists():
    wrapper = site.read_text(encoding="utf8")
    head = wrapper[:wrapper.index('<div id="squeeze-lab">')]
    pending = site.with_suffix(".html.tmp")
    pending.write_text(head + fragment + "</body>\n</html>\n", encoding="utf8")
    pending.replace(site)
