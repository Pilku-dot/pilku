"""pick.py <rule>: chooses photos that people labeled, for one of the files in rules."""

import collections, csv, json, pathlib, random, sys, tomllib, urllib.request

def labels(name):
    """Downloads one of the Open Images label files the first time."""
    file = pathlib.Path("data") / name
    file.parent.mkdir(exist_ok=True)
    if not file.exists():
        print("downloading", name, flush=True)
        part = file.with_suffix(".part")
        urllib.request.urlretrieve(f"https://storage.googleapis.com/openimages/v5/{name}", part)
        part.rename(file)
    return open(file)


if __name__ == "__main__":
    path = pathlib.Path(sys.argv[1])
    rule = tomllib.loads(path.read_text())
    out = pathlib.Path("out") / path.stem
    out.mkdir(parents=True, exist_ok=True)
    names = {a: b for a, b in csv.reader(labels("class-descriptions-boxable.csv"))}
    subject, close, vague, absent = (set(rule[k]) for k in ("subject", "close", "vague", "absent"))
    if unknown := (subject | close | vague | absent) - set(names.values()):
        sys.exit(f"Not in data/class-descriptions-boxable.csv: {sorted(unknown)}")
    if rule["mode"] not in ("refuse", "only"):
        sys.exit('mode must be "refuse" or "only"')

    chosen = []
    r = random.Random(5)
    for split, most in (("train", rule["photos"]), ("test", (1500, 700, 1500)), ("validation", (500, 200, 500))):
        yes, no = collections.defaultdict(set), collections.defaultdict(set)
        with labels(f"{split}-annotations-human-imagelabels-boxable.csv") as file:
            next(file)
            for line in file:
                i, _, label, sure = line.rstrip().split(",")
                (yes if sure[0] == "1" else no)[i].add(names[label])
        pools = {
            "subject": [i for i in yes if yes[i] & subject],
            "close": [
                i
                for i in yes
                if not yes[i] & subject and (yes[i] & close or (yes[i] & vague and len(no[i] & absent) >= 2))
            ],
            "other": [i for i in yes if not yes[i] & (subject | close | vague)],
        }
        for (kind, pool), n in zip(pools.items(), most):
            r.shuffle(pool := sorted(pool))
            chosen += [(split, i, kind) for i in pool[:n]]
            print(f"{split:10} {kind:8} {min(n, len(pool)):6} of {len(pool)}", flush=True)
    json.dump(chosen, open(out / "photos.json", "w"))
    json.dump({k: rule[k] for k in ("name", "mode")}, open(out / "rule.json", "w"))
