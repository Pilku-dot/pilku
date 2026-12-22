"""Downloads each photo and keeps only a 144 x 144 copy. Safe to run again."""

import io, json, sys, time, numpy as np, urllib.request
from concurrent.futures import ProcessPoolExecutor
from PIL import Image

L = json.load(open("data/list.json"))
seen = 0
keep = []
for x in L:
    if x[0] == "train" and x[2] == "other":
        seen += 1
        if seen > 20000:
            continue
    keep.append(x)
json.dump(keep, open("data/kept.json", "w"))


def one(x):
    for t in range(3):
        try:
            b = urllib.request.urlopen(
                f"https://open-images-dataset.s3.amazonaws.com/{x[0]}/{x[1]}.jpg", timeout=30
            ).read()
            im = Image.open(io.BytesIO(b))
            im.draft("RGB", (288, 288))
            return np.asarray(im.convert("RGB").resize((144, 144), Image.LANCZOS))
        except Exception:
            time.sleep(1 + t)
    return None


if __name__ == "__main__":
    P = np.lib.format.open_memmap("data/photos.npy", "w+", np.uint8, (len(keep), 144, 144, 3))
    ok = np.zeros(len(keep), bool)
    s = time.time()
    with ProcessPoolExecutor(64) as ex:
        for i, a in enumerate(ex.map(one, keep, chunksize=8)):
            if a is not None:
                P[i] = a
                ok[i] = True
            if i % 5000 == 0:
                print(i, "of", len(keep), round(time.time() - s), "s", flush=True)
    P.flush()
    np.save("data/ok.npy", ok)
    print("done", ok.sum(), "of", len(keep), round(time.time() - s), "s")
