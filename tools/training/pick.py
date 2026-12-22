"""Chooses photos: yes = a person confirmed alcohol. no = nothing alcoholic confirmed."""

import csv, random, collections, json

names = {a: b for a, b in csv.reader(open("data/class-descriptions-boxable.csv"))}
ALC = {"Beer", "Wine", "Cocktail", "Wine glass", "Wine rack", "Cocktail shaker"}
SOFT = {
    "Juice",
    "Coffee",
    "Coffee cup",
    "Milk",
    "Tea",
    "Mug",
    "Teapot",
    "Kettle",
    "Pitcher (Container)",
    "Blender",
}
UNSURE = {"Drink", "Bottle", "Tin can", "Drinking straw", "Bottle opener", "Tableware", "Barrel"}
out = []
r = random.Random(5)
for split, f, cap in (
    ("train", "train", (26000, 12000, 30000)),
    ("test", "test", (1500, 700, 1500)),
    ("validation", "validation", (500, 200, 500)),
):
    yes, no = collections.defaultdict(set), collections.defaultdict(set)
    with open(f"data/{f}-annotations-human-imagelabels-boxable.csv") as fh:
        next(fh)
        for line in fh:
            i, _, l, c = line.rstrip().split(",")
            (yes if c[0] == "1" else no)[i].add(names[l])
    A = [i for i in yes if yes[i] & ALC]
    print(split, "images", len(yes), "alcohol", len(A), {n: sum(n in yes[i] for i in A) for n in ALC})
    soft = [
        i
        for i in yes
        if not yes[i] & ALC
        and (yes[i] & SOFT or (yes[i] & UNSURE and len(no[i] & {"Beer", "Wine", "Cocktail"}) >= 2))
    ]
    rest = [i for i in yes if not yes[i] & (ALC | SOFT | UNSURE)]
    print("  other drinks and containers", len(soft), "everything else", len(rest))
    for kind, pool, n in (("alcohol", A, cap[0]), ("softdrink", soft, cap[1]), ("other", rest, cap[2])):
        r.shuffle(pool := sorted(pool))
        out += [(split, i, kind, sorted(yes[i])) for i in pool[:n]]
json.dump(out, open("data/list.json", "w"))
print(len(out), collections.Counter((a, c) for a, _, c, _ in out))
