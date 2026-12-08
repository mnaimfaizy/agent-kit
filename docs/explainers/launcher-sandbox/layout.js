// Layout, recomputed from the container width: one row (wide), two rows (tablet), stacked (phone).
// Regions: the runner host holds the Launcher, the isolated network and the model proxy; the
// model API and the publish job sit outside it. The relay straddles the isolated network's edge.
function layout(W, ZH) {
  var L = { W: W, zones: {}, edges: {}, regions: {} };
  function Z(id, x, y, w) {
    var h = ZH(id);
    L.zones[id] = { x: x, y: y, w: w, h: h, cx: x + w / 2, cy: y + h / 2, r: x + w, b: y + h };
    return L.zones[id];
  }
  function E(id, pts) {
    L.edges[id] = { pts: pts };
  }
  var HL = 34,
    NL = 34,
    RW = 112;
  if (W >= 980) {
    L.mode = "row";
    var P = 14,
      modelW = 150,
      gapOut = 28,
      hostW = W - modelW - gapOut;
    var aw = Math.round(Math.max(196, Math.min(250, W * 0.2))),
      cw = 186,
      gapA = 34,
      gapC = 34;
    var netX = P + aw + gapA,
      netW = hostW - P - cw - gapC - RW / 2 - netX,
      netY = HL;
    var NP = 14,
      inX = netX + NP,
      inW = netW - NP - RW / 2 - 64;
    var la = Z("launcher", P, netY, aw);
    var su = Z("setup", inX, netY + NL, inW);
    var sb = Z("sandbox", inX, su.b + 30, inW);
    var netH = sb.b + NP - netY;
    var rh = ZH("relay"),
      relayX = netX + netW - RW / 2,
      relayY = sb.y - 6;
    var re = Z("relay", relayX, relayY, RW);
    var exitY = re.y + rh / 2 + 14;
    var px = Z("proxy", netX + netW + RW / 2 + gapC, re.cy - 52, cw);
    var hostH = Math.max(netY + netH, la.b, px.b) + P;
    var mo = Z("model", hostW + gapOut, px.y + 52 - ZH("model") / 2 + 20, modelW);
    var pu = Z("publish", P, hostH + 44, aw + 30);
    L.regions.host = { x: 0, y: 0, w: hostW, h: hostH };
    L.regions.net = { x: netX, y: netY, w: netW, h: netH };
    E("launcher-setup", [
      [la.r, su.cy],
      [su.x, su.cy],
    ]);
    E("launcher-sandbox", [
      [la.r, sb.y + 64],
      [sb.x, sb.y + 64],
    ]);
    E("setup-relay", [
      [su.r, su.cy],
      [re.cx - 22, su.cy],
      [re.cx - 22, re.y],
    ]);
    E("sandbox-relay", [
      [sb.r, exitY],
      [re.x, exitY],
    ]);
    E("relay-proxy", [
      [re.r, re.cy + 14],
      [px.x, re.cy + 14],
    ]);
    E("proxy-model", [
      [px.r, mo.cy],
      [mo.x, mo.cy],
    ]);
    E("launcher-publish", [
      [la.x + aw / 2, la.b],
      [la.x + aw / 2, pu.y],
    ]);
    L.opening = { x: sb.r, y: exitY, dir: "v" };
    L.H = Math.max(pu.b, mo.b) + 4;
  } else if (W >= 620) {
    L.mode = "two";
    var P2 = 12,
      aw2 = Math.round(W * 0.34),
      gapA2 = 30;
    var netX2 = P2 + aw2 + gapA2,
      netW2 = W - P2 - netX2,
      netY2 = HL,
      NP2 = 12;
    var gut = 26,
      inX2 = netX2 + NP2,
      inW2 = netW2 - 2 * NP2 - gut;
    var la2 = Z("launcher", P2, netY2, aw2);
    var su2 = Z("setup", inX2, netY2 + NL, inW2);
    var sb2 = Z("sandbox", inX2, su2.b + 30, inW2);
    var rh2 = ZH("relay");
    var relayCx = inX2 + inW2 - RW / 2 - 16;
    var netB = sb2.b + 40 + rh2 / 2;
    var re2 = Z("relay", relayCx - RW / 2, netB - rh2 / 2, RW);
    var cw2 = 196;
    var px2 = Z("proxy", Math.min(W - P2 - cw2, relayCx - cw2 / 2), re2.b + 36, cw2);
    var hostH2 = Math.max(px2.b, la2.b) + P2;
    var mo2 = Z("model", px2.x + (cw2 - 160) / 2, hostH2 + 44, 160);
    var pu2 = Z("publish", P2, hostH2 + 44, aw2);
    var gx = inX2 + inW2 + gut / 2 + 2;
    L.regions.host = { x: 0, y: 0, w: W, h: hostH2 };
    L.regions.net = { x: netX2, y: netY2, w: netW2, h: netB - netY2 };
    E("launcher-setup", [
      [la2.r, su2.cy],
      [su2.x, su2.cy],
    ]);
    E("launcher-sandbox", [
      [la2.r, sb2.y + 64],
      [sb2.x, sb2.y + 64],
    ]);
    E("setup-relay", [
      [su2.r, su2.cy],
      [gx, su2.cy],
      [gx, re2.cy],
      [re2.r, re2.cy],
    ]);
    E("sandbox-relay", [
      [relayCx - 20, sb2.b],
      [relayCx - 20, re2.y],
    ]);
    var rpx = px2.x + cw2 / 2;
    E("relay-proxy", [
      [relayCx - 20, re2.b],
      [relayCx - 20, px2.y],
    ]);
    E("proxy-model", [
      [mo2.cx, px2.b],
      [mo2.cx, mo2.y],
    ]);
    E("launcher-publish", [
      [la2.x + aw2 / 2, la2.b],
      [la2.x + aw2 / 2, pu2.y],
    ]);
    L.opening = { x: relayCx - 20, y: sb2.b, dir: "h" };
    L.H = Math.max(pu2.b, mo2.b) + 4;
  } else {
    L.mode = "stack";
    var P3 = 8,
      G = 34,
      zw = W - P3 - G;
    var la3 = Z("launcher", P3, HL, zw);
    var netY3 = la3.b + 30,
      netX3 = P3,
      netW3 = zw;
    var inX3 = netX3 + 24,
      inW3 = netW3 - 24 - 10;
    var su3 = Z("setup", inX3, netY3 + NL, inW3);
    var sb3 = Z("sandbox", inX3, su3.b + 30, inW3);
    var rh3 = ZH("relay");
    var netB3 = sb3.b + 36 + rh3 / 2;
    var rcx = inX3 + inW3 / 2 + 20;
    var re3 = Z("relay", rcx - RW / 2, netB3 - rh3 / 2, RW);
    var cw3 = Math.min(240, zw - 20);
    var px3 = Z("proxy", P3 + (zw - cw3) / 2, re3.b + 34, cw3);
    var hostH3 = px3.b + 10;
    var mo3 = Z("model", P3 + (zw - 170) / 2, hostH3 + 36, 170);
    var pu3 = Z("publish", P3, mo3.b + 36, zw);
    var lane1 = P3 + zw + 10,
      lane3 = P3 + zw + 24,
      laneL = netX3 + 12;
    L.regions.host = { x: 0, y: 0, w: W - 2, h: hostH3 };
    L.regions.net = { x: netX3, y: netY3, w: netW3, h: netB3 - netY3 };
    E("launcher-setup", [
      [P3 + zw - 44, la3.b],
      [P3 + zw - 44, su3.y],
    ]);
    E("launcher-sandbox", [
      [la3.r, la3.b - 30],
      [lane1, la3.b - 30],
      [lane1, sb3.y + 64],
      [sb3.r, sb3.y + 64],
    ]);
    E("setup-relay", [
      [su3.x, su3.cy],
      [laneL, su3.cy],
      [laneL, re3.cy],
      [re3.x, re3.cy],
    ]);
    E("sandbox-relay", [
      [rcx, sb3.b],
      [rcx, re3.y],
    ]);
    E("relay-proxy", [
      [rcx, re3.b],
      [rcx, px3.y],
    ]);
    E("proxy-model", [
      [mo3.cx, px3.b],
      [mo3.cx, mo3.y],
    ]);
    E("launcher-publish", [
      [la3.r, la3.y + 56],
      [lane3, la3.y + 56],
      [lane3, pu3.y + 50],
      [pu3.r, pu3.y + 50],
    ]);
    L.opening = { x: rcx, y: sb3.b, dir: "h" };
    L.H = pu3.b + 4;
  }
  return L;
}
