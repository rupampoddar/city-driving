const placeSelect = document.querySelector<HTMLSelectElement>("#place")!;
const param = new URLSearchParams(location.search).get("place");
const place = param === "desert" || param === "mountain" ? param : "city";
placeSelect.value = place;
placeSelect.disabled = true;

export function enablePlaceSwitch(dirty: () => boolean, busy: () => boolean): void {
  placeSelect.disabled = false;
  placeSelect.onchange = () => {
    if (busy() || (dirty() && !confirm("Discard unsaved changes and switch places?"))) {
      placeSelect.value = place;
      return;
    }
    window.onbeforeunload = null;
    location.search = placeSelect.value === "city" ? "" : `?place=${placeSelect.value}`;
  };
}
