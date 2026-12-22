"""pick_general.py [photos]: chooses training photos for general.py, spread evenly over everything
people labeled. Leaves out photos that another folder in out already has."""

import collections, json, pathlib, random, sys
from pick import labels

most = int(sys.argv[1]) if len(sys.argv) > 1 else 100_000
known = {p[1] for f in pathlib.Path("out").glob("*/photos.json") for p in json.load(open(f))}
by = collections.defaultdict(list)
with labels("train-annotations-human-imagelabels-boxable.csv") as file:
    next(file)
    for line in file:
        i, _, label, sure = line.rstrip().split(",")
        if sure[0] == "1" and i not in known:
            by[label].append(i)
r = random.Random(7)
for pool in by.values():
    r.shuffle(pool)
chosen = {}
while len(chosen) < most and by:  # one photo of each kind at a time, rare kinds first
    for label in sorted(by, key=lambda k: len(by[k])):
        while by[label] and by[label][-1] in chosen:
            by[label].pop()
        if not by[label]:
            del by[label]
        elif len(chosen) < most:
            chosen[by[label].pop()] = label
out = pathlib.Path("out/general")
out.mkdir(parents=True, exist_ok=True)
photos = [("train", i, "general") for i in chosen]
r.shuffle(photos)
json.dump(photos, open(out / "photos.json", "w"))
print(len(photos), "photos,", len(set(chosen.values())), "kinds")
