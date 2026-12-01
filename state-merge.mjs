const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function mergeById(base, local, server, limit = Infinity) {
  if (!Array.isArray(base) || !Array.isArray(local) || !Array.isArray(server)) return null;
  const valid = (list) =>
    list.every((p) => p && typeof p.id === 'string') &&
    new Set(list.map((p) => p.id)).size === list.length;
  if (![base, local, server].every(valid)) return null;
  const map = (list) => new Map(list.map((p) => [p.id, p]));
  const [b, l, s] = [base, local, server].map(map);
  const ids = [
    ...new Set([...local.map((p) => p.id), ...server.map((p) => p.id), ...base.map((p) => p.id)]),
  ];
  const result = [];
  for (const id of ids) {
    const bv = b.get(id),
      lv = l.get(id),
      sv = s.get(id);
    if (!same(lv, bv) && !same(sv, bv) && !same(lv, sv)) return null;
    const value = same(lv, bv) ? sv : lv;
    if (value !== undefined) result.push(value);
  }
  return result.length <= limit ? result : null;
}

// All browsers observe the same server jobs. Progress may advance concurrently,
// but a late observer cannot turn a finished job back into a queued job.
export function mergeJobs(base = [], local, server) {
  if (![base, local, server].every(Array.isArray)) return null;
  const byId = (list) => new Map(list.map((item) => [item.id, item]));
  const [b, l, s] = [base, local, server].map(byId);
  const rank = { submitting: 0, queued: 1, running: 2, error: 3, cancelled: 4, complete: 5 };
  const result = [];
  for (const id of new Set([...l.keys(), ...s.keys(), ...b.keys()])) {
    const bv = b.get(id),
      lv = l.get(id),
      sv = s.get(id);
    let next;
    if (same(lv, bv)) next = sv;
    else if (same(sv, bv)) next = lv;
    else if (!lv || !sv) next = bv ? undefined : lv || sv;
    else {
      const preferred =
        (rank[lv.status] ?? 0) > (rank[sv.status] ?? 0) ||
        ((rank[lv.status] ?? 0) === (rank[sv.status] ?? 0) &&
          (lv.finishedAt ?? 0) >= (sv.finishedAt ?? 0))
          ? lv
          : sv;
      next = { ...preferred, progress: Math.max(lv.progress || 0, sv.progress || 0) };
    }
    if (next) result.push(next);
  }
  return result.sort(
    (a, b) => (b.createdAt ?? b.startedAt ?? 0) - (a.createdAt ?? a.startedAt ?? 0),
  );
}

export function mergeFields(base = {}, local, server) {
  if (
    ![base, local, server].every(
      (value) => value && typeof value === 'object' && !Array.isArray(value),
    )
  )
    return null;
  const result = {};
  for (const key of new Set([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(server),
  ])) {
    const b = base[key],
      l = local[key],
      s = server[key];
    if (!same(l, b) && !same(s, b) && !same(l, s)) return null;
    const next = same(l, b) ? s : l;
    if (next !== undefined) result[key] = next;
  }
  return result;
}
