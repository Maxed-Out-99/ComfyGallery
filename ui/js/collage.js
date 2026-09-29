// Pack in reading order into rows, preserving every image's aspect ratio.
// The final row stays at the chosen size instead of stretching a lone image.
export function packCollage(ratios, width, targetHeight, gap = 8) {
    if (!ratios.length || width <= 0) return { boxes: [], height: 0 };
    const boxes = [];
    let y = 0;
    let start = 0;
    while (start < ratios.length) {
        let end = start + 1;
        let sum = ratios[start];
        while (end < ratios.length) {
            const before = (width - gap * (end - start - 1)) / sum;
            const after = (width - gap * (end - start)) / (sum + ratios[end]);
            if (after <= 0 || Math.abs(before - targetHeight) <= Math.abs(after - targetHeight)) break;
            sum += ratios[end++];
        }
        const available = Math.max(1, width - gap * (end - start - 1));
        const height = Math.min(available / sum, end === ratios.length ? targetHeight : Infinity);
        let x = 0;
        for (let i = start; i < end; i++) {
            const itemWidth = height * ratios[i];
            boxes.push({ x, y, width: itemWidth, height });
            x += itemWidth + gap;
        }
        y += height + gap;
        start = end;
    }
    return { boxes, height: y - gap };
}

export function fitCollage(ratios, width, height, gap = 8) {
    // Row boundaries change discretely, so sample sizes rather than assuming
    // that a binary search's height function would be monotonic.
    let best = packCollage(ratios, width, 1, gap);
    let bestArea = 0;
    const maximum = Math.max(1, height, width);
    for (let step = 0; step <= 160; step++) {
        const size = 1 + (maximum - 1) * step / 160;
        const candidate = packCollage(ratios, width, size, gap);
        if (candidate.height > height + 0.01) continue;
        const area = candidate.boxes.reduce((sum, box) => sum + box.width * box.height, 0);
        if (area > bestArea) { best = candidate; bestArea = area; }
    }
    // Very narrow viewports or unusually large collections still fit intact.
    if (best.height > height && best.height > 0) {
        const scale = height / best.height;
        best = {
            height,
            boxes: best.boxes.map((box) => ({ x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale })),
        };
    }
    return best;
}

// Align both axes independently, including above/below neighbours. Resolve an
// overlap to its nearest edge so a drop never hides another panel.
export function snapFreeform(box, others, width, gap = 8, distance = 16) {
    const next = { ...box, x: Math.max(0, Math.min(width - box.width, box.x)), y: Math.max(0, box.y) };
    const xs = [0, width - box.width], ys = [0];
    for (const other of others) {
        xs.push(other.x, other.x + other.width - box.width, other.x - box.width - gap, other.x + other.width + gap);
        ys.push(other.y, other.y + other.height - box.height, other.y - box.height - gap, other.y + other.height + gap);
    }
    for (const [axis, values] of [["x", xs], ["y", ys]]) {
        const closest = values.filter((value) => value >= 0 && (axis !== "x" || value + box.width <= width + .01))
            .sort((a, b) => Math.abs(a - next[axis]) - Math.abs(b - next[axis]))[0];
        if (Math.abs(closest - next[axis]) <= distance) next[axis] = closest;
    }
    const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    if (others.some((other) => overlaps(next, other))) {
        const candidates = others.flatMap((other) => [
            { ...next, x: other.x - box.width - gap }, { ...next, x: other.x + other.width + gap },
            { ...next, y: other.y - box.height - gap }, { ...next, y: other.y + other.height + gap },
        ]).filter((candidate) => candidate.x >= 0 && candidate.y >= 0 && candidate.x + box.width <= width + .01
            && !others.some((other) => overlaps(candidate, other)));
        candidates.sort((a, b) => Math.hypot(a.x - box.x, a.y - box.y) - Math.hypot(b.x - box.x, b.y - box.y));
        return candidates[0] || { ...next, y: Math.max(0, ...others.map((other) => other.y + other.height + gap)) };
    }
    return next;
}

export function zoomFreeform(view, point, delta) {
    const scale = Math.max(0.1, Math.min(8, view.scale * Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.002)));
    const ratio = scale / view.scale;
    return { scale, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio };
}

export function moveFreeformGroup(boxes, dx, dy, others, width, distance = 16) {
    const x = Math.min(...boxes.map((box) => box.x)), y = Math.min(...boxes.map((box) => box.y));
    const group = { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
        height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
    const snapped = snapFreeform({ ...group, x: x + dx, y: y + dy }, others, width, 8, distance);
    return boxes.map((box) => ({ ...box, x: box.x + snapped.x - x, y: box.y + snapped.y - y }));
}
