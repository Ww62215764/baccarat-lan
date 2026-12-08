"""Embedded deck art used by the offline table and mobile squeeze builders."""
import base64
from pathlib import Path


def deck_art():
    work = Path(__file__).resolve().parent
    atlas = base64.b64encode((work/'standard-deck-lossless.webp').read_bytes()).decode('ascii')
    catalog = (work/'standard-deck-catalog.json').read_text(encoding='utf8').strip()
    return """  const deckTextures = new Map();
  const cardWidth = 180;
  const cardHeight = 270;
  const englishSuits = ['♠','♥','♦','♣'];
  const englishRanks = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
  // Dmitry Fomin, English pattern playing cards deck, Wikimedia Commons, CC0 1.0.
  const atlas = new Image();
  atlas.src = 'data:image/webp;base64,%s';
  const artwork = %s;
  const format = value => value.toLocaleString('zh-CN',{maximumFractionDigits:2});
  const total = () => bets.reduce((sum,bet) => sum + bet.amount,0);

""" % (atlas, catalog)
