const strip = document.getElementById("wall");

function revealSelection() {
  if (strip.scrollWidth <= strip.clientWidth) return;
  const tile = strip.querySelector("[aria-pressed=true]");
  if (tile) strip.scrollLeft = tile.offsetLeft - (strip.clientWidth - tile.offsetWidth) / 2;
}

new ResizeObserver(revealSelection).observe(strip);

// The film strip keeps a record of the checks on each photo.
export function wall(photos, select) {
  const tiles = photos.map(({ input, width, height }, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", `Photo ${i + 1}`);
    const canvas = document.createElement("canvas");
    canvas.width = width / 3;
    canvas.height = height / 3;
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let y = 0, n = 0; y < canvas.height; y++)
      for (let x = 0; x < canvas.width; x++, n += 4) {
        image.data.fill(input.at(x, y), n, n + 3);
        image.data[n + 3] = 255;
      }
    ctx.putImageData(image, 0, 0);
    button.append(canvas);
    button.onclick = () => select(i);
    return button;
  });
  strip.replaceChildren(...tiles);
  strip.hidden = tiles.length === 1;
  return {
    select(index) {
      tiles.forEach((tile, i) => tile.setAttribute("aria-pressed", String(i === index)));
      revealSelection();
    },
    mark(index, wrong) {
      const tile = tiles[index];
      tile.dataset.result = wrong || tile.dataset.result === "wrong" ? "wrong" : "ok";
      tile.setAttribute(
        "aria-label",
        `Photo ${index + 1}, ${tile.dataset.result === "wrong" ? "brightness mismatch" : "checked"}`,
      );
    },
  };
}
