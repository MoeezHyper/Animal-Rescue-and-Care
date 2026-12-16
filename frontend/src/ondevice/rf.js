// RandomForest predict_proba from a JSON tree dump of the sklearn emotion
// forests (ai-services/models/{cat,dog}_emotion_model.pkl).
//
// Supported dumps:
//   'sklearn-random-forest/v1' (ai-services/mobile_export/export_all.py):
//     { format, classes, labels, trees: [{ left, right, feature, threshold, leaf }] }
//     A node n is a leaf when left[n] === -1; feature[n] then indexes `leaf`
//     (class-probability rows). Thresholds are the largest float32 <= sklearn's
//     float64 threshold, so comparing in float32 is bit-identical to sklearn.
//   legacy { classes, trees: [{ l, r, f, t, v }] } with float64 thresholds and
//     one value row per node.
//
// sklearn casts X to float32 (its DTYPE) and goes left when x <= threshold;
// each tree's leaf row is normalised and the forest averages the trees.

const COMPILED = Symbol('compiledForest');

/**
 * Validate a dump and convert it to typed arrays once (cached on the result).
 * Throws on a malformed file so a broken asset fails loudly at load time.
 */
export function compileForest(json) {
  if (json && json[COMPILED]) return json;
  if (!json || !Array.isArray(json.classes) || !Array.isArray(json.trees) || !json.trees.length) {
    throw new Error('Invalid RandomForest JSON (expected {classes, trees}).');
  }
  const nClasses = json.classes.length;
  const trees = json.trees.map((tree, ti) => {
    const v1 = Array.isArray(tree.left);
    const left = Int32Array.from(v1 ? tree.left : tree.l);
    const right = Int32Array.from(v1 ? tree.right : tree.r);
    const feature = Int32Array.from(v1 ? tree.feature : tree.f);
    // v1 thresholds are float32 values; legacy ones are float64 (compare as such).
    const threshold = v1 ? Float32Array.from(tree.threshold) : Float64Array.from(tree.t);
    const rows = new Array(left.length).fill(null);
    for (let n = 0; n < left.length; n++) {
      if (left[n] !== -1) continue;
      const raw = v1 ? tree.leaf[feature[n]] : tree.v[n];
      if (!raw || raw.length !== nClasses) throw new Error(`RandomForest tree ${ti}: bad leaf at node ${n}`);
      // sklearn normalises the leaf distribution (DecisionTreeClassifier.predict_proba).
      let total = 0;
      for (let k = 0; k < nClasses; k++) total += raw[k];
      const norm = total > 0 ? total : 1;
      rows[n] = raw.map((x) => x / norm);
    }
    return { left, right, feature, threshold, rows };
  });
  return {
    [COMPILED]: true,
    classes: json.classes,
    labels: Array.isArray(json.labels) ? json.labels : null,
    trees,
  };
}

/**
 * @param forest    compileForest() result (raw JSON is compiled on the fly)
 * @param features  float feature vector (1024 YAMNet means)
 * @returns {number[]} class probabilities in forest.classes order
 */
export function predictProba(forest, features) {
  const compiled = compileForest(forest);
  const x = features instanceof Float32Array ? features : Float32Array.from(features);
  const nClasses = compiled.classes.length;
  const acc = new Array(nClasses).fill(0);
  for (const { left, right, feature, threshold, rows } of compiled.trees) {
    let node = 0;
    while (left[node] !== -1) node = x[feature[node]] <= threshold[node] ? left[node] : right[node];
    const row = rows[node];
    for (let k = 0; k < nClasses; k++) acc[k] += row[k];
  }
  const n = compiled.trees.length;
  return acc.map((s) => s / n);
}
