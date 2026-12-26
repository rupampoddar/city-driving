const place = new URLSearchParams(location.search).get("place");
if (place === "desert") {
  document.body.dataset.place = place;
  await import("./desert");
} else if (place === "mountain") {
  document.body.dataset.place = place;
  await import("./mountain");
} else {
  await import("./editor");
}

export {};
