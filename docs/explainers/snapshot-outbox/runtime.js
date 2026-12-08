(function () {
  "use strict";

  var DATA = JSON.parse(document.getElementById("snapshot-data").textContent);
  var SVGNS = "http://www.w3.org/2000/svg";
  var css = getComputedStyle(document.documentElement);
  var SANS = css.getPropertyValue("--sans").trim();
  var MONO = css.getPropertyValue("--mono").trim();
  var ENTRY_FONT = "12px " + MONO;
  var ENTRY_FONT_S = "11px " + MONO;
  var LABEL_FONT = "12px " + MONO;
  var MSG_FONT = "12px " + MONO;
  var CAP_FONT = "13px " + SANS;
  var CAP_FONT_S = "12px " + SANS;
  var ROW = 40; // one state entry; also its touch target
  var HEAD = 40;
  var PORT_LINE = 18; // one line naming a sandbox's opening
  var PADB = 8;
  var CAPH = 26; // capsule height
  var CAP_PAD = 8;
  var reduceQ = window.matchMedia("(prefers-reduced-motion: reduce)");

  var ZONE = {};
  var EDGE = {};
  DATA.zones.forEach(function (z, i) {
    z.index = i;
    ZONE[z.id] = z;
  });
  // A one-way lane carries messages from a to b only; the others carry both ways.
  DATA.edges.forEach(function (e) {
    EDGE[e.a + ">" + e.b] = e;
    if (!e.oneway) EDGE[e.b + ">" + e.a] = e;
  });

  var measure = document.createElement("canvas").getContext("2d");
  function textW(s, font) {
    measure.font = font;
    return measure.measureText(s).width;
  }
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }
  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }
  function el(name, attrs, parent) {
    var n = document.createElementNS(SVGNS, name);
    for (var k in attrs)
      if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function txt(parent, cls, x, y, s, anchor) {
    var t = el("text", { class: cls, x: x, y: y, "text-anchor": anchor || null }, parent);
    t.textContent = s;
    return t;
  }
  function wrap(text, maxW, font) {
    var lines = [];
    var line = "";
    text.split(" ").forEach(function (w) {
      var t = line ? line + " " + w : w;
      if (!line || textW(t, font) <= maxW) line = t;
      else {
        lines.push(line);
        line = w;
      }
    });
    if (line) lines.push(line);
    return lines;
  }
  function edgeFor(from, to) {
    var e = EDGE[from + ">" + to];
    if (!e) throw new Error("No drawn edge for " + from + " → " + to);
    return e;
  }
  function applyDelta(state, delta) {
    (delta || []).forEach(function (d) {
      var list = state[d.zone];
      var i = list.findIndex(function (e) {
        return e.key === d.key;
      });
      list[i].value = d.value;
    });
  }
  // The lines that name a sandbox's openings, under its header.
  function portLines(id, mode) {
    if (id === "chief")
      return mode === "grid"
        ? ["▲ in: the Snapshot, read-only", "▼ out: Outbox entries, each checked"]
        : ["▼ in: the Snapshot, read-only", "▲ out: Outbox entries, each checked"];
    if (id === "deleg") return ["▼▲ only the engine starts and reads it"];
    return [];
  }
  function zoneH(id, mode) {
    var h = HEAD + PADB;
    DATA.initial[id].forEach(function () {
      h += ROW;
    });
    var n = portLines(id, mode).length;
    return n ? h + n * PORT_LINE + 6 : h;
  }

  // Layout, recomputed from the container width. Wide: GitHub, the engine, the live link and the
  // Chief of Staff in one row, the Delegations under the engine. Every edge leaves a zone's
  // bottom: the Snapshot lane (and GitHub's) runs in the first lane under the row, the Outbox
  // lane in the second, and captions sit in the band under both. Narrow: the zones stacked,
  // adjacent zones joined straight through the gap, the Delegations through a side channel.
  var GRID_MIN = 1000;
  function layout(W) {
    var L = { W: W, zones: {}, edges: {}, inLane: {}, ports: {} };
    function Z(id, x, y, w, h) {
      L.zones[id] = { x: x, y: y, w: w, h: h, cx: x + w / 2 };
      return L.zones[id];
    }

    if (W >= GRID_MIN) {
      L.mode = "grid";
      var g = Math.round(clamp(W * 0.03, 26, 40));
      var avail = W - 3 * g,
        fr = [0.24, 0.28, 0.18, 0.3],
        xs = [],
        ws = [],
        x = 0;
      fr.forEach(function (f) {
        xs.push(x);
        ws.push(avail * f);
        x += avail * f + g;
      });
      var h1 = Math.max(
        zoneH("github", "grid"),
        zoneH("engine", "grid"),
        zoneH("link", "grid"),
        zoneH("chief", "grid"),
      );
      var L1 = h1 + 22,
        L2 = h1 + 48,
        bandTop = h1 + 62,
        CB = 66,
        top2 = bandTop + CB + 12;
      var G = Z("github", xs[0], 0, ws[0], h1),
        E = Z("engine", xs[1], 0, ws[1], h1),
        K = Z("link", xs[2], 0, ws[2], h1),
        C = Z("chief", xs[3], 0, ws[3], h1);
      var D = Z("deleg", xs[1], top2, ws[1], zoneH("deleg", "grid"));
      var band = { x: 0, y: bandTop, w: W, h: CB };
      L.band = band;
      var capW = Math.min(360, W / 3);
      var at = function (z, f) {
        return z.x + z.w * f;
      };
      // From a's bottom at fa, along lane ly, up into b's bottom at fb.
      var hop = function (a, fa, b, fb, ly) {
        return {
          pts: [
            [at(a, fa), h1],
            [at(a, fa), ly],
            [at(b, fb), ly],
            [at(b, fb), h1],
          ],
          t0: 30,
          t1: 30,
          cap: { target: [(at(a, fa) + at(b, fb)) / 2, ly], side: "below" },
        };
      };
      // The stubs are placed so no lane crosses another's stub.
      L.edges["github-engine"] = hop(G, 0.7, E, 0.18, L1);
      L.edges["snap-host"] = hop(E, 0.72, K, 0.28, L1);
      L.edges["snap-in"] = hop(K, 0.72, C, 0.16, L1);
      L.edges["out-out"] = hop(C, 0.42, K, 0.6, L2);
      L.edges["out-host"] = hop(K, 0.4, E, 0.45, L2);
      var dx = at(E, 0.3);
      L.edges["engine-deleg"] = {
        pts: [
          [dx, h1],
          [dx, top2],
        ],
        t0: 30,
        t1: 30,
        cap: { target: [dx, bandTop + CB / 2], side: "beside" },
      };
      L.ports.chief = [at(C, 0.16), at(C, 0.42)].map(function (px) {
        return { x: px, y: h1 };
      });
      L.ports.deleg = [{ x: dx, y: top2 }];
      L.inLane.github = { target: [at(G, 0.35), h1], side: "below" };
      L.inLane.engine = { target: [at(E, 0.6), h1], side: "below" };
      L.inLane.link = { target: [at(K, 0.5), h1], side: "below" };
      L.inLane.chief = { target: [at(C, 0.7), h1], side: "below" };
      L.inLane.deleg = { target: [at(D, 0.7), top2], side: "above" };
      L.capBox = function () {
        return { x: 0, y: band.y, w: W, h: band.h, wrap: capW - 2 * CAP_PAD - 8, maxW: capW };
      };
      L.H = top2 + D.h + 4;
    } else {
      L.mode = "stack";
      var CH = 36,
        zw = W - CH,
        GAP = 128;
      var order = ["github", "engine", "link", "chief", "deleg"];
      var y = 0;
      order.forEach(function (id) {
        var h = zoneH(id, "stack");
        Z(id, 0, y, zw, h);
        y += h + GAP;
      });
      L.H = y - GAP + 4;
      // a above b, straight through the gap at f of the width
      var adj = function (a, b, f) {
        var A = L.zones[a],
          B = L.zones[b];
        return {
          pts: [
            [zw * f, A.y + A.h],
            [zw * f, B.y],
          ],
          t0: 30,
          t1: 30,
        };
      };
      var rev = function (p) {
        return { pts: p.pts.slice().reverse(), t0: p.t1, t1: p.t0 };
      };
      L.edges["github-engine"] = adj("github", "engine", 0.5);
      L.edges["snap-host"] = adj("engine", "link", 0.3);
      L.edges["out-host"] = rev(adj("engine", "link", 0.7));
      L.edges["snap-in"] = adj("link", "chief", 0.3);
      L.edges["out-out"] = rev(adj("link", "chief", 0.7));
      // The Delegations: from the engine's bottom, down a channel right of the zones, past the
      // live link and the Chief of Staff without touching either.
      var En = L.zones.engine,
        Dn = L.zones.deleg,
        sx = zw * 0.9,
        lx = zw + 12;
      L.edges["engine-deleg"] = {
        pts: [
          [sx, En.y + En.h],
          [sx, En.y + En.h + 18],
          [lx, En.y + En.h + 18],
          [lx, Dn.y - 18],
          [sx, Dn.y - 18],
          [sx, Dn.y],
        ],
        t0: 26,
        t1: 26,
      };
      L.ports.chief = [
        { x: zw * 0.3, y: L.zones.chief.y },
        { x: zw * 0.7, y: L.zones.chief.y },
      ];
      L.ports.deleg = [{ x: sx, y: Dn.y }];
      L.inLane.github = { zone: "github", end: "bottom" };
      L.inLane.engine = { zone: "engine", end: "bottom" };
      L.inLane.link = { zone: "link", end: "bottom" };
      L.inLane.chief = { zone: "chief", end: "bottom" };
      L.inLane.deleg = { zone: "deleg", end: "top" };
      // The caption goes in the gap next to where the message comes to rest, in the half of the
      // gap away from it.
      L.capBox = function (cap) {
        var z = L.zones[cap.zone],
          idx = order.indexOf(cap.zone);
        var up = cap.end === "top";
        if (cap.inZone) up = idx > 0 && cap.end !== "bottom";
        var gapTop = up ? L.zones[order[idx - 1]].y + L.zones[order[idx - 1]].h : z.y + z.h;
        var box = { x: 0, w: zw - 6, wrap: zw - 6 - 2 * CAP_PAD - 8, maxW: zw - 6 };
        if (cap.inZone) {
          box.y = gapTop + 8;
          box.h = GAP - 16;
        } else if (up) {
          box.y = gapTop + 6;
          box.h = GAP - 52;
        } else {
          box.y = gapTop + 46;
          box.h = GAP - 52;
        }
        return box;
      };
    }
    return L;
  }

  function pointAt(p, f) {
    var pts = p.pts,
      lens = [],
      total = 0;
    for (var i = 1; i < pts.length; i++) {
      var l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      lens.push(l);
      total += l;
    }
    var d = p.t0 + f * (total - p.t0 - p.t1);
    for (var j = 0; j < lens.length; j++) {
      if (d <= lens[j] || j === lens.length - 1) {
        var k = lens[j] ? clamp(d / lens[j], 0, 1) : 0;
        return [
          pts[j][0] + (pts[j + 1][0] - pts[j][0]) * k,
          pts[j][1] + (pts[j + 1][1] - pts[j][1]) * k,
        ];
      }
      d -= lens[j];
    }
    return pts[pts.length - 1];
  }
  function ease(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  // The actor's mark, drawn as a shape so it survives greyscale: square = engine,
  // diamond = Chief of Staff, circle = live link, triangle = GitHub, hexagon = Delegation.
  function actorMark(parent, actor, cx, cy, r) {
    if (actor === "engine")
      return el(
        "rect",
        { class: "amark", x: cx - r, y: cy - r, width: 2 * r, height: 2 * r },
        parent,
      );
    if (actor === "chief")
      return el(
        "path",
        {
          class: "amark",
          d:
            "M" +
            cx +
            " " +
            (cy - r - 1.5) +
            " L" +
            (cx + r + 1.5) +
            " " +
            cy +
            " L" +
            cx +
            " " +
            (cy + r + 1.5) +
            " L" +
            (cx - r - 1.5) +
            " " +
            cy +
            " Z",
        },
        parent,
      );
    if (actor === "link")
      return el("circle", { class: "amark", cx: cx, cy: cy, r: r + 0.5 }, parent);
    if (actor === "deleg") {
      var hx = [];
      for (var k = 0; k < 6; k++) {
        var an = (Math.PI / 3) * k;
        hx.push(
          (cx + (r + 1) * Math.cos(an)).toFixed(2) + " " + (cy + (r + 1) * Math.sin(an)).toFixed(2),
        );
      }
      return el("path", { class: "amark", d: "M" + hx.join(" L") + " Z" }, parent);
    }
    return el(
      "path",
      {
        class: "amark",
        d:
          "M" +
          (cx - r) +
          " " +
          (cy - r) +
          " L" +
          (cx + r + 1) +
          " " +
          cy +
          " L" +
          (cx - r) +
          " " +
          (cy + r) +
          " Z",
      },
      parent,
    );
  }

  // ---- Stage: draws zones, edges, the current message and its caption from a state ----------
  function Stage(svg) {
    this.svg = svg;
    this.state = clone(DATA.initial);
    this.focus = null;
    this.edge = null;
    this.caption = null;
    this.msg = null;
    this.changed = {};
    this.same = null;
    this.landing = null;
    this.anim = null;
    this.landTimer = null;
    var self = this;
    this.width = Math.floor(svg.parentNode.clientWidth) || 343;
    this.L = layout(this.width);
    this.render();
    new ResizeObserver(function () {
      var w = Math.floor(svg.parentNode.clientWidth);
      if (w && w !== self.width) {
        self.width = w;
        self.L = layout(w);
        self.render();
      }
    }).observe(svg.parentNode);
  }
  Stage.prototype.render = function () {
    var svg = this.svg,
      L = this.L,
      self = this;
    var had =
      svg.contains(document.activeElement) && document.activeElement !== svg
        ? document.activeElement
        : null;
    var refocus =
      had && had.getAttribute("data-open")
        ? '[data-open="' +
          had.getAttribute("data-open") +
          '"]' +
          (had.getAttribute("data-key")
            ? '[data-zone="' +
              had.getAttribute("data-zone") +
              '"][data-key="' +
              had.getAttribute("data-key") +
              '"]'
            : "")
        : null;
    Array.prototype.slice.call(svg.childNodes).forEach(function (n) {
      if (n.nodeName !== "desc") svg.removeChild(n);
    });
    svg.setAttribute("viewBox", "0 0 " + L.W + " " + L.H);
    svg.setAttribute("height", L.H);
    // The hatch that marks untrusted text, so it reads without colour.
    var defs = el("defs", {}, svg);
    var pat = el(
      "pattern",
      {
        id: "hatch",
        width: 6,
        height: 6,
        patternUnits: "userSpaceOnUse",
        patternTransform: "rotate(45)",
      },
      defs,
    );
    el("line", { class: "hatch-line", x1: 0, y1: 0, x2: 0, y2: 6 }, pat);
    var gE = el("g", { class: "edges" }, svg);
    var gZ = el("g", { class: "zones" }, svg);
    var gC = el("g", { class: "captions" }, svg);
    var gM = el("g", { class: "msgs" }, svg);
    DATA.edges.forEach(function (e) {
      var p = L.edges[e.id];
      el(
        "polyline",
        {
          class: "edge" + (self.edge === e.id ? " now" : ""),
          "data-edge": e.id,
          points: p.pts
            .map(function (q) {
              return q.join(",");
            })
            .join(" "),
        },
        gE,
      );
    });
    // A one-way lane names what it carries and ends in an arrowhead into the zone it reaches.
    var LANE_TEXT = { snapshot: "Snapshot · read-only", outbox: "Outbox entries" };
    DATA.edges.forEach(function (e) {
      if (!e.oneway) return;
      var pts = L.edges[e.id].pts,
        n = pts.length,
        tip = pts[n - 1],
        prev = pts[n - 2];
      var dx = Math.sign(tip[0] - prev[0]),
        dy = Math.sign(tip[1] - prev[1]);
      var bx = tip[0] - dx * 9,
        by = tip[1] - dy * 9;
      el(
        "path",
        {
          class: "lane-head" + (self.edge === e.id ? " now" : ""),
          d:
            "M" +
            tip[0] +
            " " +
            tip[1] +
            " L" +
            (bx - dy * 5) +
            " " +
            (by - dx * 5) +
            " L" +
            (bx + dy * 5) +
            " " +
            (by + dx * 5) +
            " Z",
        },
        gE,
      );
      // The message on the lane names what it carries, so the lane's own label steps aside.
      if (self.edge === e.id && self.msg) return;
      var label = LANE_TEXT[e.lane];
      if (L.mode === "grid") {
        var a = pts[1],
          b = pts[2];
        txt(gE, "lane-text", (a[0] + b[0]) / 2, a[1] - 5, label, "middle");
      } else {
        var top = Math.min(pts[0][1], tip[1]),
          bot = Math.max(pts[0][1], tip[1]);
        // The lane on the left names itself to its left, the one on the right to its right.
        var left = tip[0] < L.W / 2;
        var short = (dy > 0 ? "▼ " : "▲ ") + (e.lane === "snapshot" ? "Snapshot" : "Outbox");
        var t = txt(gE, "lane-text", tip[0] + (left ? -7 : 7), (top + bot) / 2 + 4, short);
        t.setAttribute("text-anchor", left ? "end" : "start");
      }
    });
    DATA.zones.forEach(function (z) {
      self.drawZone(gZ, z);
    });
    if (this.caption) this.drawCaption(gC);
    if (this.msg) this.drawMsg(gM);
    if (refocus) {
      var again = svg.querySelector(refocus);
      if (again) again.focus();
      else svg.focus();
    }
  };
  function fit(s, font, smallFont, maxW) {
    return textW(s, font) <= maxW ? font : smallFont;
  }
  // Each entry's outcome is a glyph first: a value that starts with ✕ is a refusal, one with ✓
  // an acceptance. A vouched fact and untrusted text differ by their mark and pattern too.
  Stage.prototype.drawZone = function (layer, z) {
    var r = this.L.zones[z.id],
      self = this,
      list = this.state[z.id] || [];
    var cls = "zone zone-" + z.id + (z.sandbox ? " sandbox" : "");
    if (this.focus) cls += this.focus.indexOf(z.id) >= 0 ? " active" : " recede";
    if (this.landing === z.id) cls += " land";
    var g = el("g", { class: cls, "data-zone": z.id }, layer);
    el("rect", { class: "zbg", x: r.x, y: r.y, width: r.w, height: r.h, rx: 10 }, g);
    if (z.sandbox) {
      // The closed box, with a gap at each opening the layout gives it.
      el(
        "rect",
        { class: "wall", x: r.x + 1.5, y: r.y + 1.5, width: r.w - 3, height: r.h - 3, rx: 9 },
        g,
      );
      (this.L.ports[z.id] || []).forEach(function (p) {
        el("rect", { class: "port", x: p.x - 7, y: p.y - 5, width: 14, height: 10 }, g);
      });
    }
    txt(g, "zlabel", r.x + 14, r.y + 26, z.label);
    var role = txt(g, "zrole", r.x + r.w - 14, r.y + 26, z.role, "end");
    if (textW(z.label, "bold 15px " + SANS) + textW(z.role, "12px " + SANS) + 40 > r.w)
      role.setAttribute("class", "zrole tiny");
    var ports = portLines(z.id, this.L.mode);
    var y = r.y + HEAD;
    ports.forEach(function (line, i) {
      txt(g, "zport", r.x + 14, y + 12 + i * PORT_LINE, line);
    });
    if (ports.length) y += ports.length * PORT_LINE + 6;
    var col = 0;
    list.forEach(function (e) {
      col = Math.max(col, textW(e.label, LABEL_FONT) + (e.kind ? 16 : 0));
    });
    col += 12;
    list.forEach(function (e) {
      var h = ROW;
      var ecls = "entry";
      if (self.changed[z.id + ":" + e.key]) ecls += " changed";
      if (e.kind) ecls += " " + e.kind;
      var v0 = String(e.value);
      if (v0.charAt(0) === "✕") ecls += " refused";
      else if (v0.charAt(0) === "✓") ecls += " accepted";
      var kindWord =
        e.kind === "vouched"
          ? " (vouched facts)"
          : e.kind === "untrusted"
            ? " (untrusted text)"
            : "";
      var eg = el(
        "g",
        {
          class: ecls,
          role: "button",
          tabindex: "0",
          "data-open": "entry",
          "data-zone": z.id,
          "data-key": e.key,
          "aria-label": z.label + ", " + e.label + kindWord + ": " + e.value + ". Open details.",
        },
        g,
      );
      el("rect", { class: "hit", x: r.x + 6, y: y, width: r.w - 12, height: h, rx: 6 }, eg);
      var lx = r.x + 14;
      if (e.kind) {
        // ■ vouched, ⚠ untrusted: the mark, not only the colour, tells them apart.
        txt(eg, "kmark", lx, y + h / 2 + 4, e.kind === "vouched" ? "■" : "⚠");
        lx += 16;
      }
      var avail = r.w - 28 - col;
      var vf = fit(e.value, ENTRY_FONT, ENTRY_FONT_S, avail);
      var lab = txt(eg, "elabel", lx, y + h / 2 + 4, e.label);
      var v = txt(
        eg,
        "evalue" + (vf === ENTRY_FONT_S ? " small" : ""),
        r.x + 14 + col,
        y + h / 2 + 4,
        e.value,
      );
      if (textW(e.value, vf) > avail) {
        // last resort: below the label, full width
        v.setAttribute("x", r.x + 14);
        v.setAttribute("y", y + h / 2 + 12);
        lab.setAttribute("y", y + h / 2 - 5);
        var mk = eg.querySelector(".kmark");
        if (mk) mk.setAttribute("y", y + h / 2 - 5);
      }
      y += h;
    });
  };
  Stage.prototype.drawCaption = function (layer) {
    var c = this.caption,
      L = this.L;
    var tgt, capInfo;
    if (L.mode === "grid") {
      capInfo = c.zone ? L.inLane[c.zone] : L.edges[c.edge].cap;
      tgt = capInfo.target;
    } else {
      if (c.zone) {
        var zr = L.zones[c.zone],
          li = L.inLane[c.zone];
        capInfo = { zone: c.zone, end: li.end, inZone: true };
        tgt = [zr.cx, li.end === "top" ? zr.y : zr.y + zr.h];
      } else {
        var path = this.path(c.beat),
          end = path.pts[path.pts.length - 1],
          dest = L.zones[c.beat.to];
        capInfo = { zone: c.beat.to, end: Math.abs(end[1] - dest.y) < 1 ? "top" : "bottom" };
        tgt = pointAt(path, 1);
      }
    }
    var box = L.capBox(capInfo),
      font = CAP_FONT,
      lh = 17;
    var lines = wrap(c.text, box.wrap, font);
    if (lines.length * lh + 2 * CAP_PAD > box.h) {
      font = CAP_FONT_S;
      lh = 15;
      lines = wrap(c.text, box.wrap, font);
    }
    var tw = 0;
    lines.forEach(function (s) {
      tw = Math.max(tw, textW(s, font));
    });
    var w = Math.min(box.maxW, Math.ceil(tw) + 2 * CAP_PAD + 8);
    var h = lines.length * lh + 2 * CAP_PAD - 2;
    var x, y;
    if (L.mode === "grid") {
      y = box.y + (box.h - h) / 2;
      if (capInfo.side === "beside") {
        // Clear of the capsule that rests on this edge, whose half-width is at most about 100.
        x = tgt[0] + 104 + w <= L.W ? tgt[0] + 104 : tgt[0] - 104 - w;
        tgt = [tgt[0], y + h / 2];
      } else {
        x = clamp(tgt[0] - w / 2, 0, L.W - w);
        if (capInfo.side === "below" && !c.zone) y = box.y + 4;
        if (capInfo.side === "above" && !c.zone) y = box.y + box.h - h - 4;
        if (c.zone) y = capInfo.side === "above" ? box.y + box.h - h - 4 : box.y + 4;
      }
    } else {
      x = box.x;
      y = capInfo.end === "top" && !capInfo.inZone ? box.y : box.y + box.h - h;
      if (capInfo.inZone) y = capInfo.end === "top" ? box.y + box.h - h : box.y;
    }
    var g = el("g", { class: "caption", "aria-hidden": "true", "data-cap": "1" }, layer);
    var px = clamp(tgt[0], x, x + w),
      py = clamp(tgt[1], y, y + h);
    el("line", { class: "leader", x1: px, y1: py, x2: tgt[0], y2: tgt[1] }, g);
    el("circle", { class: "leader-dot", cx: tgt[0], cy: tgt[1], r: 2.5 }, g);
    el("rect", { class: "cbg", x: x, y: y, width: w, height: h, rx: 6 }, g);
    el("rect", { class: "cbar", x: x, y: y, width: 3, height: h, rx: 1.5 }, g);
    lines.forEach(function (s, i) {
      txt(
        g,
        "ctext" + (font === CAP_FONT_S ? " small" : ""),
        x + CAP_PAD + 6,
        y + CAP_PAD + 11 + i * lh,
        s,
      );
    });
  };
  Stage.prototype.path = function (beat) {
    var e = edgeFor(beat.from, beat.to),
      p = this.L.edges[e.id];
    if (e.a === beat.from) return p;
    return { pts: p.pts.slice().reverse(), t0: p.t1, t1: p.t0 };
  };
  Stage.prototype.drawMsg = function (layer) {
    var beat = this.msg.beat;
    var w = Math.ceil(textW(beat.msg, MSG_FONT)) + 20 + 16;
    this.msgW = w;
    var g = el(
      "g",
      {
        class: "msg actor-" + beat.actor,
        role: "button",
        tabindex: "0",
        "data-open": "msg",
        "aria-label":
          DATA.actors[beat.actor] +
          ": " +
          beat.msg +
          ", " +
          ZONE[beat.from].label +
          " to " +
          ZONE[beat.to].label +
          ". Open details.",
      },
      layer,
    );
    el("rect", { class: "hit", x: -w / 2, y: -20, width: w, height: 40, rx: 8 }, g);
    el(
      "rect",
      {
        class: "mbody",
        x: -w / 2,
        y: -CAPH / 2,
        width: w,
        height: CAPH,
        rx: beat.actor === "engine" ? 3 : CAPH / 2,
      },
      g,
    );
    var tx = -w / 2 + 10;
    actorMark(g, beat.actor, tx + 5, 0, 4.5);
    txt(g, "mtext", tx + 16, 4, beat.msg);
    this.msgG = g;
    this.placeMsg();
  };
  Stage.prototype.placeMsg = function () {
    if (!this.msgG || !this.msg) return;
    var pt = pointAt(this.path(this.msg.beat), this.msg.f);
    // A capsule near the stage's edge (the narrow layout's side channel) stays inside it.
    var half = (this.msgW || 0) / 2;
    pt = [clamp(pt[0], half, this.L.W - half), pt[1]];
    this.msgG.setAttribute(
      "transform",
      "translate(" + pt[0].toFixed(1) + "," + pt[1].toFixed(1) + ")",
    );
  };
  Stage.prototype.setBeat = function (beat) {
    this.focus = beat.in ? [beat.in] : [beat.from, beat.to];
    this.edge = beat.in ? null : edgeFor(beat.from, beat.to).id;
    this.caption = beat.caption
      ? { text: beat.caption, zone: beat.in || null, edge: this.edge, beat: beat }
      : null;
    this.same = beat.same || null;
  };
  Stage.prototype.mark = function (beat) {
    var self = this;
    (beat.delta || []).forEach(function (d) {
      self.changed[d.zone + ":" + d.key] = true;
    });
  };
  Stage.prototype.cancel = function () {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = null;
    if (this.landTimer) clearTimeout(this.landTimer);
    this.landTimer = null;
  };
  Stage.prototype.show = function (state, beat) {
    this.cancel();
    this.state = state;
    this.landing = null;
    this.changed = {};
    if (beat) {
      this.setBeat(beat);
      this.mark(beat);
      this.msg = beat.in ? null : { beat: beat, f: 1 };
    } else {
      this.focus = null;
      this.edge = null;
      this.caption = null;
      this.msg = null;
      this.same = null;
    }
    this.render();
  };
  Stage.prototype.land = function (beat, done) {
    var self = this;
    applyDelta(this.state, beat.delta);
    this.mark(beat);
    this.landing = beat.in || beat.to;
    if (this.msg) this.msg.f = 1;
    this.render();
    var zone = this.landing;
    this.landTimer = setTimeout(function () {
      self.landTimer = null;
      if (self.landing !== zone) return;
      self.landing = null;
      var zg = self.svg.querySelector('.zone[data-zone="' + zone + '"]');
      if (zg) zg.classList.remove("land");
    }, 650);
    if (done) done();
  };
  Stage.prototype.playBeat = function (beat, ms, done) {
    var self = this;
    this.cancel();
    this.changed = {};
    this.setBeat(beat);
    if (beat.in) {
      this.msg = null;
      this.land(beat, done);
      return;
    }
    this.msg = { beat: beat, f: 0 };
    this.render();
    if (!(ms > 0)) {
      this.land(beat, done);
      return;
    }
    var start = null;
    var frame = function (ts) {
      if (start === null) start = ts;
      var t = Math.min(1, (ts - start) / ms);
      self.msg.f = ease(t);
      self.placeMsg();
      if (t < 1) self.anim = requestAnimationFrame(frame);
      else {
        self.anim = null;
        self.land(beat, done);
      }
    };
    this.anim = requestAnimationFrame(frame);
  };

  // ---- Inspector -------------------------------------------------------------------------------
  var insp = document.getElementById("inspector");
  var inspTitle = document.getElementById("insp-title");
  var inspBody = document.getElementById("insp-body");
  var inspClose = document.getElementById("insp-close");
  var opener = null;
  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function refsNode(refs) {
    var p = node("p", "refs", "Refs: ");
    (refs || []).forEach(function (r, i) {
      if (i) p.appendChild(document.createTextNode(", "));
      p.appendChild(node("code", null, r));
    });
    return p;
  }
  function openInspector(title, parts, resolveOpener) {
    inspTitle.textContent = title;
    inspBody.textContent = "";
    parts.forEach(function (p) {
      if (p) inspBody.appendChild(p);
    });
    opener = resolveOpener;
    insp.hidden = false;
    document.body.classList.add("insp-open");
    inspClose.focus();
  }
  function closeInspector() {
    if (insp.hidden) return;
    insp.hidden = true;
    document.body.classList.remove("insp-open");
    var find = opener;
    opener = null;
    var target = find && find();
    if (target) target.focus();
  }
  inspClose.addEventListener("click", closeInspector);
  document.addEventListener(
    "keydown",
    function (e) {
      if (e.key === "Escape" && !insp.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeInspector();
      }
    },
    true,
  );
  function inspectMessage(beat, resolve) {
    var d = beat.detail || {};
    openInspector(
      "Message · " + beat.msg,
      [
        node(
          "p",
          "kind",
          DATA.actors[beat.actor] + " · " + ZONE[beat.from].label + " → " + ZONE[beat.to].label,
        ),
        d.shape ? node("pre", null, d.shape) : null,
        d.note ? node("p", null, d.note) : null,
        refsNode(beat.refs),
      ],
      resolve,
    );
  }
  function inspectEntry(stage, zone, key, resolve) {
    var entry = (stage.state[zone] || []).find(function (e) {
      return e.key === key;
    });
    if (!entry) return;
    var rec = DATA.inspect[zone + ":" + key] || { title: entry.label, shape: "", refs: [] };
    openInspector(
      rec.title,
      [
        node("p", "kind", ZONE[zone].label + " state"),
        node("p", null, "Now: " + entry.value),
        rec.shape ? node("pre", null, rec.shape) : null,
        refsNode(rec.refs),
      ],
      resolve,
    );
  }
  function wireStage(stage) {
    function act(target) {
      var t = target.closest ? target.closest("[data-open]") : null;
      if (!t || !stage.svg.contains(t)) return false;
      if (t.getAttribute("data-open") === "msg") {
        if (stage.msg)
          inspectMessage(stage.msg.beat, function () {
            return stage.svg.querySelector('[data-open="msg"]');
          });
      } else {
        var zone = t.getAttribute("data-zone"),
          key = t.getAttribute("data-key");
        inspectEntry(stage, zone, key, function () {
          return stage.svg.querySelector(
            '[data-open="entry"][data-zone="' + zone + '"][data-key="' + key + '"]',
          );
        });
      }
      return true;
    }
    stage.svg.addEventListener("click", function (e) {
      act(e.target);
    });
    stage.svg.addEventListener("keydown", function (e) {
      if ((e.key === "Enter" || e.key === " ") && act(e.target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
  }

  // ---- Story -----------------------------------------------------------------------------------
  var story = new Stage(document.getElementById("story-stage"));
  wireStage(story);
  var positions = [];
  DATA.chapters.forEach(function (ch, ci) {
    positions.push({ ci: ci, beat: null, n: 0 });
    ch.beats.forEach(function (b, bi) {
      positions.push({ ci: ci, beat: b, n: bi + 1 });
    });
  });
  var chStart = DATA.chapters.map(function (ch, ci) {
    return positions.findIndex(function (p) {
      return p.ci === ci;
    });
  });
  var posOfBeat = {};
  positions.forEach(function (p, i) {
    if (p.beat) posOfBeat[p.beat.id] = i;
  });
  var LAST = positions.length - 1;
  var cur = 0,
    playing = false,
    busy = false,
    timer = null,
    speed = 1;
  var gates = {},
    answers = {};

  function haltAfter(p) {
    var n = positions[p + 1];
    if (!n || !n.beat) return null;
    return (
      DATA.halts.find(function (h) {
        return h.before === n.beat.id;
      }) || null
    );
  }
  function checkpointAfter(p) {
    var n = positions[p + 1];
    if (!n || !n.beat) return null;
    return (
      DATA.checkpoints.find(function (c) {
        return c.before === n.beat.id;
      }) || null
    );
  }
  function blocked(p) {
    var h = haltAfter(p);
    return h && !gates[h.id] ? h : null;
  }
  function pendingCp(p) {
    var c = checkpointAfter(p);
    return c && !answers[c.id] ? c : null;
  }
  function reach(p) {
    for (var i = 0; i < p; i++) if (blocked(i)) return i;
    return p;
  }
  function canGo() {
    return cur < LAST && !blocked(cur);
  }
  // A chapter's start delta (its scenario premise) applies at the chapter's first position.
  function stateAt(p) {
    var s = clone(DATA.initial);
    for (var i = 0; i <= p; i++) {
      if (positions[i].beat) applyDelta(s, positions[i].beat.delta);
      else if (DATA.chapters[positions[i].ci].start)
        applyDelta(s, DATA.chapters[positions[i].ci].start);
    }
    return s;
  }
  function travelMs() {
    return reduceQ.matches ? 0 : 600 / speed;
  }
  function dwellMs() {
    return 1600 / speed;
  }

  var rail = document.getElementById("rail");
  var chapterLine = document.getElementById("chapter-line");
  var promptBox = document.getElementById("prompt");
  var backBtn = document.getElementById("back");
  var playBtn = document.getElementById("play");
  var nextBtn = document.getElementById("next");
  var nextWhy = document.getElementById("next-why");
  var scrub = document.getElementById("scrub");
  var replayBtn = document.getElementById("replay");
  var live = document.getElementById("live");
  var speedBtns = Array.prototype.slice.call(document.querySelectorAll(".sp"));
  var logEl = document.getElementById("log");

  var chips = DATA.chapters.map(function (ch, ci) {
    var b = node("button", "chip");
    b.type = "button";
    var halted = DATA.halts.some(function (h) {
      return ch.beats.some(function (bt) {
        return bt.id === h.before;
      });
    });
    b.textContent = ci + 1 + " · " + ch.title + (halted ? " ✋" : "");
    if (halted)
      b.setAttribute("aria-label", "Chapter " + (ci + 1) + ": " + ch.title + " (has a halt)");
    b.addEventListener("click", function () {
      jump(chStart[ci]);
    });
    rail.appendChild(b);
    return b;
  });

  function say(s) {
    live.textContent = "";
    setTimeout(function () {
      live.textContent = s;
    }, 30);
  }
  function announce() {
    var pos = positions[cur],
      ch = DATA.chapters[pos.ci];
    if (!pos.beat) {
      say("Chapter " + (pos.ci + 1) + ": " + ch.title + ". " + ch.settles);
      return;
    }
    var b = pos.beat;
    var route = b.in
      ? "In the " + ZONE[b.in].label
      : ZONE[b.from].label + " to " + ZONE[b.to].label;
    say("Beat " + pos.n + " of " + ch.beats.length + ". " + route + ": " + b.caption);
  }

  var promptKey = "";
  function renderPrompt() {
    var h = blocked(cur),
      cp = checkpointAfter(cur),
      key = "";
    if (h) key = "halt:" + h.id;
    else if (cp && cur === posOfBeat[cp.before] - 1)
      key = "cp:" + cp.id + ":" + (answers[cp.id] ? "done" : "open");
    else if (cur === LAST) key = "end";
    if (key === promptKey) return;
    promptKey = key;
    promptBox.textContent = "";
    promptBox.hidden = !key;
    if (!key) return;
    if (h) {
      promptBox.appendChild(node("p", null, "✋ The real process waits here. " + h.waitsOn));
      var row = node("div", "row");
      var gate = node("button", "t primary", h.gate);
      gate.type = "button";
      gate.setAttribute("data-gate", h.id);
      gate.addEventListener("click", function () {
        gates[h.id] = true;
        promptKey = "";
        if (pendingCp(cur)) {
          update();
          var first = promptBox.querySelector(".choice");
          if (first) first.focus();
        } else stepForward();
      });
      row.appendChild(gate);
      row.appendChild(node("span", "muted", "Next stays off until the gate opens."));
      promptBox.appendChild(row);
    } else if (cp) {
      var done = answers[cp.id];
      var q = node("p");
      q.appendChild(node("strong", null, "Predict. "));
      q.appendChild(document.createTextNode(cp.question));
      promptBox.appendChild(q);
      var choices = node("div", "row");
      choices.setAttribute("role", "group");
      choices.setAttribute("aria-label", "Choices");
      cp.choices.forEach(function (c, i) {
        var label = c;
        if (done && !done.skipped && i === cp.correct) label = "✓ " + c;
        var b = node("button", "t choice", label);
        b.type = "button";
        if (done) {
          b.disabled = true;
          if (i === cp.correct) b.classList.add("right");
          if (done.choice === i) b.classList.add("picked");
        }
        b.addEventListener("click", function () {
          answers[cp.id] = { choice: i };
          promptKey = "";
          renderPrompt();
          say(
            (i === cp.correct
              ? "Right. "
              : "Not quite. The answer is: " + cp.choices[cp.correct] + ". ") + cp.why,
          );
          var cont = promptBox.querySelector(".continue");
          if (cont) cont.focus();
        });
        choices.appendChild(b);
      });
      promptBox.appendChild(choices);
      if (done) {
        var why = node("p", "why");
        why.appendChild(
          node(
            "strong",
            null,
            done.skipped ? "Answer: " : done.choice === cp.correct ? "Right. " : "The answer: ",
          ),
        );
        why.appendChild(
          document.createTextNode(
            (done.choice === cp.correct ? "" : cp.choices[cp.correct] + ". ") + cp.why + " ",
          ),
        );
        why.appendChild(refsNode(cp.refs));
        promptBox.appendChild(why);
        var cont = node("button", "t primary continue", "Continue");
        cont.type = "button";
        cont.addEventListener("click", function () {
          stepForward();
        });
        promptBox.appendChild(cont);
      } else {
        var skip = node("button", "t", "Skip");
        skip.type = "button";
        skip.addEventListener("click", function () {
          answers[cp.id] = { skipped: true };
          promptKey = "";
          stepForward();
        });
        choices.appendChild(skip);
      }
    } else {
      var end = node(
        "p",
        null,
        "End of the story: the engine verified the head on GitHub itself, and the Stage ended done. ",
      );
      var a = node("a", null, "Read the reference below.");
      a.href = "#reference";
      end.appendChild(a);
      promptBox.appendChild(end);
    }
  }

  function update() {
    var pos = positions[cur],
      ch = DATA.chapters[pos.ci];
    chips.forEach(function (b, i) {
      b.setAttribute("aria-current", i === pos.ci ? "step" : "false");
    });
    // On a phone the rail is one scrolling row: keep the current chip in view, sideways only.
    var chip = chips[pos.ci];
    if (rail.scrollWidth > rail.clientWidth) {
      var left = chip.offsetLeft - rail.offsetLeft,
        right = left + chip.offsetWidth;
      if (left < rail.scrollLeft) rail.scrollLeft = left;
      else if (right > rail.scrollLeft + rail.clientWidth)
        rail.scrollLeft = right - rail.clientWidth;
    }
    chapterLine.textContent = "";
    chapterLine.appendChild(node("b", null, "Chapter " + (pos.ci + 1) + " · " + ch.title));
    chapterLine.appendChild(document.createTextNode(" — settles: " + ch.settles));
    if (ch.disclaimer) {
      var dis = node("span", "disclaimer");
      dis.appendChild(node("strong", null, "Example premise. "));
      dis.appendChild(
        document.createTextNode(ch.disclaimer + (ch.startNote ? " " + ch.startNote : "")),
      );
      chapterLine.appendChild(dis);
    }
    backBtn.disabled = cur === 0;
    var h = blocked(cur);
    nextBtn.disabled = !canGo();
    nextBtn.textContent = h ? "Next ✋" : "Next";
    nextWhy.textContent = h
      ? "Next is off: the process waits at the halt. Use the gate button first."
      : "";
    playBtn.textContent = playing ? "Pause" : "Play";
    playBtn.disabled = !playing && !canGo();
    scrub.max = String(ch.beats.length);
    scrub.value = String(cur - chStart[pos.ci]);
    scrub.setAttribute(
      "aria-valuetext",
      pos.beat ? "Beat " + pos.n + " of " + ch.beats.length : "Chapter start",
    );
    var mark = pos.beat
      ? logEl.querySelector('[data-beat="' + pos.beat.id + '"]')
      : logEl.querySelector('[data-chapter="' + ch.id + '"]');
    Array.prototype.forEach.call(logEl.querySelectorAll(".now"), function (n) {
      n.classList.remove("now");
      n.removeAttribute("aria-current");
    });
    if (mark) {
      mark.classList.add("now");
      mark.setAttribute("aria-current", "step");
    }
    renderPrompt();
  }

  function show(p) {
    story.cancel();
    busy = false;
    cur = p;
    story.show(stateAt(p), positions[p].beat);
    update();
    announce();
  }
  function pause() {
    playing = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    update();
  }
  function jump(p) {
    pause();
    var target = clamp(p, 0, LAST),
      r = reach(target);
    show(r);
    if (r < target) say("The real process waits at the halt first. Use the gate button to go on.");
  }
  function stepForward() {
    if (busy || !canGo()) return false;
    var cp = pendingCp(cur);
    if (cp) answers[cp.id] = { skipped: true };
    busy = true;
    cur += 1;
    var pos = positions[cur];
    update();
    if (!pos.beat) {
      story.show(stateAt(cur), null);
      busy = false;
      announce();
      update();
      landed();
      return true;
    }
    announce();
    story.playBeat(pos.beat, travelMs(), function () {
      busy = false;
      update();
      landed();
    });
    return true;
  }
  function landed() {
    if (!playing) return;
    var cp = pendingCp(cur);
    if (cur >= LAST || blocked(cur) || cp) {
      playing = false;
      update();
      if (cp) say("Predict: " + cp.question);
      return;
    }
    timer = setTimeout(function () {
      timer = null;
      if (playing) stepForward();
    }, dwellMs());
  }
  function togglePlay() {
    if (playing) {
      pause();
      return;
    }
    if (!canGo()) return;
    playing = true;
    update();
    if (!busy) stepForward();
  }
  function back() {
    pause();
    if (cur > 0) show(cur - 1);
  }
  function chapterStep(dir) {
    var ci = positions[cur].ci;
    if (dir > 0) {
      if (ci + 1 < chStart.length) jump(chStart[ci + 1]);
    } else jump(cur > chStart[ci] ? chStart[ci] : chStart[Math.max(0, ci - 1)]);
  }

  backBtn.addEventListener("click", back);
  playBtn.addEventListener("click", togglePlay);
  nextBtn.addEventListener("click", function () {
    pause();
    stepForward();
  });
  replayBtn.addEventListener("click", function () {
    jump(chStart[positions[cur].ci]);
    togglePlay();
  });
  scrub.addEventListener("input", function () {
    jump(chStart[positions[cur].ci] + Number(scrub.value));
  });
  speedBtns.forEach(function (b) {
    b.addEventListener("click", function () {
      speed = Number(b.getAttribute("data-speed"));
      speedBtns.forEach(function (o) {
        o.setAttribute("aria-pressed", String(o === b));
      });
    });
  });
  document.getElementById("story").addEventListener("keydown", function (e) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    var t = e.target,
      tag = t.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (e.shiftKey) chapterStep(1);
      else {
        pause();
        stepForward();
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (e.shiftKey) chapterStep(-1);
      else back();
    } else if (e.key === " ") {
      if (tag === "BUTTON" || tag === "A" || t.getAttribute("role") === "button") return;
      e.preventDefault();
      togglePlay();
    }
  });
  Array.prototype.forEach.call(logEl.querySelectorAll(".log-go"), function (a) {
    a.addEventListener("click", function (e) {
      e.preventDefault();
      var beat = a.getAttribute("data-go-beat"),
        ch = a.getAttribute("data-go-chapter");
      var p = beat
        ? posOfBeat[beat]
        : chStart[
            DATA.chapters.findIndex(function (c) {
              return c.id === ch;
            })
          ];
      jump(p);
      var box = story.svg.getBoundingClientRect();
      if (box.bottom < 0 || box.top > window.innerHeight)
        story.svg.scrollIntoView({
          block: "center",
          behavior: reduceQ.matches ? "auto" : "smooth",
        });
    });
  });
  document.getElementById("open-all").addEventListener("change", function (e) {
    logEl.classList.toggle("details-open", e.target.checked);
  });

  show(0);

  // ---- Reference panels and theme --------------------------------------------------------------
  var toggles = Array.prototype.slice.call(document.querySelectorAll(".ref-toggle"));
  var expandAll = document.getElementById("expand-all");
  function setPanel(btn, open) {
    btn.setAttribute("aria-expanded", String(open));
    document.getElementById(btn.getAttribute("aria-controls")).classList.toggle("collapsed", !open);
  }
  function syncExpandAll() {
    var all = toggles.every(function (b) {
      return b.getAttribute("aria-expanded") === "true";
    });
    expandAll.textContent = all ? "Collapse all" : "Expand all";
    expandAll.setAttribute("aria-expanded", String(all));
  }
  toggles.forEach(function (b) {
    setPanel(b, false);
    b.addEventListener("click", function () {
      setPanel(b, b.getAttribute("aria-expanded") !== "true");
      syncExpandAll();
    });
  });
  expandAll.addEventListener("click", function () {
    var open = expandAll.getAttribute("aria-expanded") !== "true";
    toggles.forEach(function (b) {
      setPanel(b, open);
    });
    syncExpandAll();
  });

  var themeBtn = document.getElementById("theme");
  var MODES = ["auto", "light", "dark"];
  function themeNow() {
    return document.documentElement.getAttribute("data-theme") || "auto";
  }
  function paintTheme() {
    themeBtn.textContent = "Theme: " + themeNow();
  }
  themeBtn.addEventListener("click", function () {
    var next = MODES[(MODES.indexOf(themeNow()) + 1) % MODES.length];
    if (next === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", next);
    try {
      if (next === "auto") localStorage.removeItem("snapshot-outbox-theme");
      else localStorage.setItem("snapshot-outbox-theme", next);
    } catch (e) {
      /* opaque origin: the choice lasts for this visit */
    }
    paintTheme();
  });
  paintTheme();
})();
