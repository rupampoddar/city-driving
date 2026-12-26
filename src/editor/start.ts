const place = new URLSearchParams(location.search).get("place");
if (place === "desert") {
  document.body.dataset.place = place;
  await import("./desert");
} else {
  await import("./editor");
}

export {};
