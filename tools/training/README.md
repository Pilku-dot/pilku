# Make an AI for your own rule

These scripts make a small AI that the Pilku contract can run. You describe the rule in a text file. A person or a coding assistant can follow these steps.

You need Python 3.11 or newer, an NVIDIA graphics card with about 8 GB of memory, 16 GB of RAM and about 15 GB of free disk.

```bash
pip install -r requirements.txt
```

1. Copy a file in [rules](rules) and change it. [only-dogs-and-cats.toml](rules/only-dogs-and-cats.toml) explains each line. Use names from the [601 things labeled in Open Images](https://storage.googleapis.com/openimages/v5/class-descriptions-boxable.csv), spelled the same way.
2. Make the AI:

   ```bash
   ./make.sh rules/only-dogs-and-cats.toml
   ```

3. Read the table it prints. It shows what the AI did with ads it never saw. If too many go to the wrong side, add more names to `close`, or raise `photos`.
4. Add `ai.bin` and `ai.json`, from `out/only-dogs-and-cats`, on [Your own AI](https://pilku.vercel.app/rule.html). You get a number.
5. Choose that number in [Your ad space](https://pilku.vercel.app/owner.html).

## What each script does

| Script | What it does |
|---|---|
| `pick.py` | Chooses photos that people labeled. The first run downloads the label files, about 420 MB. |
| `get.py` | Downloads the photos and keeps small copies. |
| `layouts.py` | Draws random ad layouts with colors and words. Every rule shares them. |
| `small_ai.py` | What both trainings share: the made-up ads, the large open model and the small AI's structure. |
| `train.py` | Puts the photos in the layouts, asks a large open model about each ad, and trains the small AI to agree with it and with the labels. |

To start again with other photos, delete the rule's folder in `out`.

## The general AI

Rule 2 is the AI that owners teach. It has no rule of its own: it learned to describe pictures as the large model does. To make one like it, first make the two rules above, then:

```bash
python3 pick_general.py && python3 get.py general && python3 general.py
```

Ours used 170,424 photos: those of our two rules and 100,000 more, spread over 585 kinds of things. The download took about 42 minutes and the training about 25 with an RTX 4080. Our computer had 52 GB of RAM, and we haven't tried with less.

## The files

- `ai.bin` has exactly 149,604 bytes: the numbers the AI learned, in the order that [model.rs](../../contract/src/model.rs) reads them.
- `ai.json` has the rule's name and two limits. An ad that scores below `low` goes up. From `high` on, it's refused. Between them, the owner decides.

You can train with your own code if it writes these two files.

## Your own photos

If Open Images doesn't have your subject, write `photos.json`, `photos.npy`, `ok.npy` and `rule.json` yourself in `out/<name>` and run `python3 train.py rules/<name>.toml`. `pick.py` and `get.py` show their format. You need photos in all nine groups: `train`, `validation` and `test`, each with `subject`, `close` and `other`. We haven't tried this.
