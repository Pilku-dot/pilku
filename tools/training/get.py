"""get.py <rule>: downloads each chosen photo and keeps only a 144 x 144 copy."""

import io, json, pathlib, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor
import numpy as np
from PIL import Image

out = pathlib.Path("out") / pathlib.Path(sys.argv[1]).stem


def one(photo):
    split, name, _ = photo
    for wait in range(3):
        try:
            url = f"https://open-images-dataset.s3.amazonaws.com/{split}/{name}.jpg"
            im = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=30).read()))
            im.draft("RGB", (288, 288))
            return np.asarray(im.convert("RGB").resize((144, 144), Image.LANCZOS))
        except Exception:
            time.sleep(1 + wait)
    return None


def several(photos):
    with ThreadPoolExecutor(16) as threads:
        return list(threads.map(one, photos))


if __name__ == "__main__":
    chosen = json.load(open(out / "photos.json"))
    copies = np.lib.format.open_memmap(out / "photos.npy", "w+", np.uint8, (len(chosen), 144, 144, 3))
    ok = np.zeros(len(chosen), bool)
    start = time.time()
    with ProcessPoolExecutor(16) as workers:
        groups = [chosen[i : i + 64] for i in range(0, len(chosen), 64)]
        for g, group in enumerate(workers.map(several, groups)):
            for i, copy in enumerate(group, g * 64):
                if copy is not None:
                    copies[i], ok[i] = copy, True
            if g % 50 == 0:
                print(f"{g * 64} of {len(chosen)}, {time.time() - start:.0f} s", flush=True)
    copies.flush()
    np.save(out / "ok.npy", ok)
    print(f"done, {ok.sum()} of {len(chosen)} photos, {time.time() - start:.0f} s")
