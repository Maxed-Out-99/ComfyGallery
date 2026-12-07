const IMAGE_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

export function galleryImageType({ name }) {
  return IMAGE_TYPES.get(name.split(".").pop().toLowerCase()) || "";
}

export function galleryNodeElement(target) {
  return target?.closest?.(".lg-node[data-node-id]");
}

export function galleryFileTransfer(files) {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  return transfer;
}

export function galleryDragEvent(type, point, dataTransfer) {
  return new DragEvent(type, {
    clientX: point.x, clientY: point.y, bubbles: true, cancelable: true, dataTransfer,
  });
}
