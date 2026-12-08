from collections import deque
import json

from PIL import Image


atlas = Image.open("work/standard-deck.png").convert("RGBA")
width, height = 180, 270
ranks = ("A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K")
suits = ("♠", "♥", "♦", "♣")


def artwork_components(card):
    pixels = card.load()
    ink = {
        (x, y)
        for y in range(4, height - 4)
        for x in range(4, width - 4)
        if pixels[x, y][3] >= 178 and min(pixels[x, y][:3]) < 162
    }
    components = []
    while ink:
        first = ink.pop()
        queue = deque([first])
        part = [first]
        while queue:
            x, y = queue.popleft()
            for point in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if point in ink:
                    ink.remove(point)
                    queue.append(point)
                    part.append(point)
        if len(part) >= 9:
            xs, ys = zip(*part)
            components.append((len(part), min(xs), min(ys), max(xs) + 1, max(ys) + 1))
    return components


def card_catalog(card, rank, suit):
    parts = artwork_components(card)
    # The English pattern has two small corner indices and all value pips in the central field.
    first = [part for part in parts if part[3] <= 28 and part[4] <= 75]
    last = [part for part in parts if part[1] >= width - 28 and part[2] >= height - 75]
    assert first and last, (rank, suit, first, last)
    bounds = [
        [min(part[1] for part in corner) - 2, min(part[2] for part in corner) - 2,
         max(part[3] for part in corner) + 2, max(part[4] for part in corner) + 2]
        for corner in (first, last)
    ]
    center = [part for part in parts if part[1] >= 27 and part[3] <= width - 27]
    if rank in ("J", "Q", "K"):
        # Require each portion of the court drawing, in place of numeric pip groups.
        pips = [[x, y, x + 13, y + 20] for y in (20, 63, 119, 175, 228) for x in (47, 83, 120)]
    elif rank == "A" and suit == "♠":
        pips = [[min(p[1] for p in center), min(p[2] for p in center),
                 max(p[3] for p in center), max(p[4] for p in center)]]
    else:
        count = 1 if rank == "A" else int(rank)
        pips = [list(part[1:]) for part in sorted(center, reverse=True)[:count]]
        assert len(pips) == count, (rank, suit, center)
        assert all(right - left > 12 and bottom - top > 12 for left, top, right, bottom in pips), (rank, suit, pips)
    return {"indices": bounds, "pips": pips}


catalog = {}
for row, suit in enumerate(suits):
    for column, rank in enumerate(ranks):
        left, top = column * width, row * height
        card = atlas.crop((left, top, left + width, top + height))
        catalog[rank + suit] = card_catalog(card, rank, suit)

with open("work/standard-deck-catalog.json", "w", encoding="utf-8") as handle:
    json.dump(catalog, handle, ensure_ascii=False, separators=(",", ":"))

print(f"Catalogued corner marks and pip geometry for {len(catalog)} cards.")
