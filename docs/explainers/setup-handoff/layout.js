// Layout, recomputed from the container width. Wide: the setup container, the Launcher and the
// agent's container in one row, so the only way from one container to the other runs through the
// Launcher; the gap under the Launcher is marked "no edge". Tablet: the Launcher above, the two
// containers side by side under it, the gap between them marked. Phone: stacked, the gap between
// the two containers marked, the Launcher's edge to the agent's container in a side lane.
function layout(W, ZH) {
  var L = { W: W, zones: {}, edges: {} };
  function Z(id, x, y, w) {
    var h = ZH(id, w);
    L.zones[id] = { x: x, y: y, w: w, h: h, cx: x + w / 2, cy: y + h / 2, r: x + w, b: y + h };
    return L.zones[id];
  }
  function E(id, pts) {
    L.edges[id] = { pts: pts };
  }
  if (W >= 900) {
    L.mode = "row";
    var P = 14,
      G = 64,
      T = 8;
    var lw = Math.round(Math.max(240, Math.min(300, W * 0.24)));
    var cw = Math.floor((W - 2 * P - lw - 2 * G) / 2);
    var su = Z("setup", P, T, cw);
    var la = Z("launcher", P + cw + G, T + 40, lw);
    var ag = Z("agent", la.r + G, T, cw);
    var ey = la.y + 64;
    E("launcher-setup", [
      [la.x, ey],
      [su.r, ey],
    ]);
    E("launcher-agent", [
      [la.r, ey + 24],
      [ag.x, ey + 24],
    ]);
    var low = Math.min(su.b, ag.b);
    var ny, pts;
    if (low - 50 > la.b + 70) {
      // Straight across the gap under the Launcher.
      ny = Math.round(la.b + (low - la.b) / 2);
      pts = [
        [su.r, ny],
        [ag.x, ny],
      ];
    } else {
      // Short containers (the sandbox): under all three zones.
      ny = Math.max(la.b, su.b, ag.b) + 30;
      pts = [
        [su.cx, su.b],
        [su.cx, ny],
        [ag.cx, ny],
        [ag.cx, ag.b],
      ];
    }
    L.noEdge = { pts: pts, mark: [la.cx, ny], text: [la.cx, ny + 30], anchor: "middle" };
    L.H = Math.max(su.b, ag.b, ny + 40) + 8;
  } else if (W >= 560) {
    L.mode = "two";
    var P2 = 10,
      G2 = 66,
      T2 = 8;
    var cw2 = Math.floor((W - 2 * P2 - G2) / 2);
    var la2 = Z("launcher", P2, T2, W - 2 * P2);
    var su2 = Z("setup", P2, la2.b + 52, cw2);
    var ag2 = Z("agent", su2.r + G2, la2.b + 52, cw2);
    E("launcher-setup", [
      [su2.x + 44, la2.b],
      [su2.x + 44, su2.y],
    ]);
    E("launcher-agent", [
      [ag2.x + 44, la2.b],
      [ag2.x + 44, ag2.y],
    ]);
    var ny2 = su2.y + 150;
    var mx = su2.r + G2 / 2;
    L.noEdge = {
      pts: [
        [su2.r, ny2],
        [ag2.x, ny2],
      ],
      mark: [mx, ny2],
      text: [mx, ny2 + 30],
      anchor: "middle",
      split: true,
    };
    L.H = Math.max(su2.b, ag2.b) + 8;
  } else {
    L.mode = "stack";
    var P3 = 8,
      lane = 30,
      T3 = 8;
    var zw = W - P3 - lane - 4;
    var la3 = Z("launcher", P3, T3, zw);
    var su3 = Z("setup", P3, la3.b + 44, zw);
    var ag3 = Z("agent", P3, su3.b + 76, zw);
    var lx = P3 + zw + lane / 2;
    E("launcher-setup", [
      [P3 + 44, la3.b],
      [P3 + 44, su3.y],
    ]);
    E("launcher-agent", [
      [la3.r, la3.b - 24],
      [lx, la3.b - 24],
      [lx, ag3.y + 60],
      [ag3.r, ag3.y + 60],
    ]);
    L.noEdge = {
      pts: [
        [P3 + 44, su3.b],
        [P3 + 44, ag3.y],
      ],
      mark: [P3 + 44, su3.b + 38],
      text: [P3 + 64, su3.b + 42],
      anchor: "start",
    };
    L.H = ag3.b + 8;
  }
  return L;
}
