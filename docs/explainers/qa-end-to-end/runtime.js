(function () {
  "use strict";

  var DATA = JSON.parse(document.getElementById("qa-data").textContent);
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
  var LINE = 15; // one more line of a wrapped value
  var HEAD = 40;
  var TAG = 18; // the line naming a contract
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
  DATA.edges.forEach(function (e) {
    EDGE[e.a + ">" + e.b] = e;
    EDGE[e.b + ">" + e.a] = e;
  });
  // Every value an entry ever shows, so its row is sized once for all of them.
  var VALUES = {};
  function noteValue(zone, key, value) {
    var k = zone + ":" + key;
    (VALUES[k] = VALUES[k] || []).push(String(value));
  }
  Object.keys(DATA.initial).forEach(function (zone) {
    DATA.initial[zone].forEach(function (e) {
      noteValue(zone, e.key, e.value);
    });
  });
  DATA.chapters.forEach(function (ch) {
    ch.beats.forEach(function (b) {
      (b.delta || []).forEach(function (d) {
        noteValue(d.zone, d.key, d.value);
      });
    });
    (ch.start || []).forEach(function (d) {
      noteValue(d.zone, d.key, d.value);
    });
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

  // How a zone's entries sit at width w. An entry whose every value fits beside its label is one
  // row; else its value goes under the label, wrapped, and the row is as tall as its longest.
  function entryCol(id) {
    var col = 0;
    DATA.initial[id].forEach(function (e) {
      col = Math.max(col, textW(e.label, LABEL_FONT) + (e.kind ? 16 : 0));
    });
    return col + 12;
  }
  function entryRows(id, w) {
    var col = entryCol(id),
      avail = w - 28 - col,
      full = w - 28;
    return DATA.initial[id].map(function (e) {
      var vals = VALUES[id + ":" + e.key] || [e.value];
      var inline = vals.every(function (v) {
        return textW(v, ENTRY_FONT_S) <= avail;
      });
      if (inline) return { key: e.key, h: ROW, block: false };
      var lines = 1;
      vals.forEach(function (v) {
        lines = Math.max(lines, wrap(v, full, ENTRY_FONT_S).length);
      });
      return { key: e.key, h: Math.max(ROW, 24 + lines * LINE + 6), block: true };
    });
  }
  function zoneH(id, w) {
    var h = HEAD + PADB + (ZONE[id].contract ? TAG : 0);
    entryRows(id, w).forEach(function (r) {
      h += r.h;
    });
    return h;
  }

  // Layout, recomputed from the container width. Wide: two rows of four, every edge leaving a
  // zone's bottom (or row 2's top) into a lane between the rows, captions in the band under the
  // lanes. Narrow: the zones stacked, neighbours joined straight through the gap, the others
  // through channels beside the zones.
  var GRID_MIN = 1000;
  var ROW1 = ["compose", "plan", "runner", "drivers"];
  var ROW2 = ["pr", "factory", "evidence", "app"];
  var STACK = ["compose", "plan", "runner", "evidence", "drivers", "app", "pr", "factory"];
  function layout(W) {
    var L = { W: W, zones: {}, edges: {}, inLane: {} };
    function Z(id, x, y, w, h) {
      L.zones[id] = { x: x, y: y, w: w, h: h, cx: x + w / 2 };
      return L.zones[id];
    }
    if (W >= GRID_MIN) {
      L.mode = "grid";
      var g = Math.round(clamp(W * 0.03, 24, 36));
      var avail = W - 3 * g,
        fr = [0.23, 0.27, 0.27, 0.23],
        xs = [],
        ws = [],
        x = 0;
      fr.forEach(function (f) {
        xs.push(x);
        ws.push(avail * f);
        x += avail * f + g;
      });
      var h1 = 0,
        h2 = 0;
      ROW1.forEach(function (id, i) {
        h1 = Math.max(h1, zoneH(id, ws[i]));
      });
      ROW2.forEach(function (id, i) {
        h2 = Math.max(h2, zoneH(id, ws[i]));
      });
      var L1 = h1 + 18,
        L2 = h1 + 40,
        bandTop = h1 + 54,
        CB = 78,
        top2 = bandTop + CB + 30,
        L3 = top2 - 16;
      ROW1.forEach(function (id, i) {
        Z(id, xs[i], 0, ws[i], h1);
      });
      ROW2.forEach(function (id, i) {
        Z(id, xs[i], top2, ws[i], h2);
      });
      var at = function (id, f) {
        return L.zones[id].x + L.zones[id].w * f;
      };
      var path = function (a, fa, b, fb, ly, ya, yb) {
        return {
          pts: [
            [at(a, fa), ya],
            [at(a, fa), ly],
            [at(b, fb), ly],
            [at(b, fb), yb],
          ],
          t0: 30,
          t1: 30,
        };
      };
      // The stubs are placed so no edge crosses another.
      L.edges["compose-plan"] = path("compose", 0.7, "plan", 0.3, L1, h1, h1);
      L.edges["plan-runner"] = path("plan", 0.7, "runner", 0.12, L1, h1, h1);
      L.edges["runner-drivers"] = path("runner", 0.8, "drivers", 0.2, L1, h1, h1);
      L.edges["compose-pr"] = path("compose", 0.15, "pr", 0.15, L2, h1, top2);
      L.edges["runner-pr"] = path("runner", 0.35, "pr", 0.35, L2, h1, top2);
      L.edges["runner-evidence"] = path("runner", 0.6, "evidence", 0.6, L2, h1, top2);
      L.edges["drivers-evidence"] = path("drivers", 0.4, "evidence", 0.85, L2, h1, top2);
      L.edges["drivers-app"] = path("drivers", 0.75, "app", 0.75, L2, h1, top2);
      L.edges["factory-pr"] = path("factory", 0.3, "pr", 0.65, L3, top2, top2);
      ROW1.forEach(function (id) {
        L.inLane[id] = { target: [at(id, 0.5), h1] };
      });
      ROW2.forEach(function (id) {
        L.inLane[id] = { target: [at(id, 0.5), top2] };
      });
      L.band = { y: bandTop, h: CB, maxW: Math.min(340, W / 3) };
      L.H = top2 + h2 + 4;
    } else {
      L.mode = "stack";
      var LCH = 30,
        RCH = 24,
        zx = LCH,
        zw = W - LCH - RCH,
        GAP = 148;
      var y = 0;
      STACK.forEach(function (id) {
        var h = zoneH(id, zw);
        Z(id, zx, y, zw, h);
        y += h + GAP;
      });
      L.H = y + 4; // the last gap holds the last zone's captions
      L.gap = GAP;
      var fx = function (f) {
        return zx + zw * f;
      };
      var bottom = function (id) {
        return L.zones[id].y + L.zones[id].h;
      };
      var top = function (id) {
        return L.zones[id].y;
      };
      // a above b, straight through the gap
      var down = function (a, b, f) {
        return {
          pts: [
            [fx(f), bottom(a)],
            [fx(f), top(b)],
          ],
          t0: 30,
          t1: 30,
        };
      };
      var up = function (a, b, f) {
        return {
          pts: [
            [fx(f), top(a)],
            [fx(f), bottom(b)],
          ],
          t0: 30,
          t1: 30,
        };
      };
      // From a's bottom, out to a channel at cx, down past the zones, in to b's top.
      var side = function (a, b, f, cx, drop) {
        return {
          pts: [
            [fx(f), bottom(a)],
            [fx(f), bottom(a) + 18],
            [cx, bottom(a) + 18],
            [cx, top(b) - drop],
            [fx(f), top(b) - drop],
            [fx(f), top(b)],
          ],
          t0: 26,
          t1: 26,
        };
      };
      L.edges["compose-plan"] = down("compose", "plan", 0.5);
      L.edges["plan-runner"] = down("plan", "runner", 0.5);
      L.edges["runner-evidence"] = down("runner", "evidence", 0.5);
      L.edges["drivers-evidence"] = up("drivers", "evidence", 0.5);
      L.edges["drivers-app"] = down("drivers", "app", 0.5);
      L.edges["factory-pr"] = up("factory", "pr", 0.5);
      L.edges["runner-drivers"] = side("runner", "drivers", 0.85, zx + zw + 12, 18);
      L.edges["runner-pr"] = side("runner", "pr", 0.22, zx - 10, 30);
      L.edges["compose-pr"] = side("compose", "pr", 0.1, zx - 22, 18);
      STACK.forEach(function (id) {
        L.inLane[id] = { zone: id };
      });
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

  // The actor's mark, drawn as a shape so it survives greyscale: diamond = qa-plan,
  // circle = manual-qa, triangle = a driver, square = the Factory's engine.
  function actorMark(parent, actor, cx, cy, r) {
    if (actor === "factory")
      return el(
        "rect",
        { class: "amark", x: cx - r, y: cy - r, width: 2 * r, height: 2 * r },
        parent,
      );
    if (actor === "compose")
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
    if (actor === "runner")
      return el("circle", { class: "amark", cx: cx, cy: cy, r: r + 0.5 }, parent);
    return el(
      "path",
      {
        class: "amark",
        d:
          "M" +
          cx +
          " " +
          (cy - r - 1) +
          " L" +
          (cx + r + 1) +
          " " +
          (cy + r) +
          " L" +
          (cx - r - 1) +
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
  // Each entry's outcome is a glyph first: ✓ passed or accepted, ◐ held for a person. A contract
  // entry carries the ▣ mark and a double border, so it reads without colour.
  Stage.prototype.drawZone = function (layer, z) {
    var r = this.L.zones[z.id],
      self = this,
      list = this.state[z.id] || [];
    var cls = "zone zone-" + z.id + (z.contract ? " contract" : "");
    if (this.focus) cls += this.focus.indexOf(z.id) >= 0 ? " active" : " recede";
    if (this.landing === z.id) cls += " land";
    var g = el("g", { class: cls, "data-zone": z.id }, layer);
    el("rect", { class: "zbg", x: r.x, y: r.y, width: r.w, height: r.h, rx: 10 }, g);
    if (z.contract)
      el(
        "rect",
        { class: "cwall", x: r.x + 4, y: r.y + 4, width: r.w - 8, height: r.h - 8, rx: 7 },
        g,
      );
    txt(g, "zlabel", r.x + 14, r.y + 26, z.label);
    var role = txt(g, "zrole", r.x + r.w - 14, r.y + 26, z.role, "end");
    if (textW(z.label, "bold 15px " + SANS) + textW(z.role, "12px " + SANS) + 40 > r.w)
      role.setAttribute("class", "zrole tiny");
    var y = r.y + HEAD;
    if (z.contract) {
      txt(g, "ztag", r.x + 14, y + 10, "▣ the only way to manual-qa");
      y += TAG;
    }
    var rows = entryRows(z.id, r.w);
    var col = entryCol(z.id);
    list.forEach(function (e, i) {
      var h = rows[i].h;
      var ecls = "entry";
      if (self.changed[z.id + ":" + e.key]) ecls += " changed";
      if (e.kind) ecls += " " + e.kind;
      var v0 = String(e.value);
      if (v0.charAt(0) === "◐") ecls += " held";
      else if (v0.charAt(0) === "✓") ecls += " accepted";
      var kindWord = e.kind === "contract" ? " (contract)" : "";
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
      if (e.kind === "contract")
        el(
          "rect",
          { class: "cline", x: r.x + 9, y: y + 3, width: r.w - 18, height: h - 6, rx: 4 },
          eg,
        );
      var lx = r.x + 14;
      if (e.kind) {
        txt(eg, "kmark", lx, rows[i].block ? y + 17 : y + h / 2 + 4, "▣");
        lx += 16;
      }
      if (!rows[i].block) {
        var avail = r.w - 28 - col;
        var vf = fit(e.value, ENTRY_FONT, ENTRY_FONT_S, avail);
        txt(eg, "elabel", lx, y + h / 2 + 4, e.label);
        txt(
          eg,
          "evalue" + (vf === ENTRY_FONT_S ? " small" : ""),
          r.x + 14 + col,
          y + h / 2 + 4,
          e.value,
        );
      } else {
        // The label on its own line, the value wrapped under it at full width.
        txt(eg, "elabel", lx, y + 17, e.label);
        wrap(String(e.value), r.w - 28, ENTRY_FONT_S).forEach(function (line, k) {
          txt(eg, "evalue small", r.x + 14, y + 17 + (k + 1) * LINE + 2, line);
        });
      }
      y += h;
    });
  };
  // Where the caption's zone or message comes to rest, and the box it may sit in.
  Stage.prototype.drawCaption = function (layer) {
    var c = this.caption,
      L = this.L;
    var tgt,
      box,
      avoid = null;
    if (this.msg) {
      var rest = pointAt(this.path(c.beat), 1),
        mw = Math.ceil(textW(c.beat.msg, MSG_FONT)) + 36 + 12;
      rest = [clamp(rest[0], mw / 2, L.W - mw / 2), rest[1]];
      avoid = { x: rest[0] - mw / 2, y: rest[1] - CAPH / 2 - 6, w: mw, h: CAPH + 12 };
    }
    if (L.mode === "grid") {
      box = { y: L.band.y, h: L.band.h, maxW: L.band.maxW, wrap: L.band.maxW - 2 * CAP_PAD - 8 };
      tgt = c.zone ? L.inLane[c.zone].target : pointAt(this.path(c.beat), 1);
    } else {
      // The gap on the far side of the zone from where the message arrives; under it for a
      // beat inside one zone.
      var id = c.zone || c.beat.to,
        zr = L.zones[id],
        idx = STACK.indexOf(id);
      var below = true;
      if (!c.zone) {
        var end = this.path(c.beat).pts.slice(-1)[0];
        below = Math.abs(end[1] - zr.y) < 1;
      }
      if (!below && idx === 0) below = true;
      var gapTop = below ? zr.y + zr.h : L.zones[STACK[idx - 1]].y + L.zones[STACK[idx - 1]].h;
      var last = below && idx === STACK.length - 1;
      var inset = last ? 12 : 36;
      box = {
        x: zr.x,
        y: gapTop + inset,
        h: L.gap - 2 * inset,
        maxW: zr.w,
        wrap: zr.w - 2 * CAP_PAD - 8,
      };
      tgt = [zr.cx, below ? zr.y + zr.h : zr.y];
    }
    var font = CAP_FONT,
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
      x = clamp(tgt[0] - w / 2, 0, L.W - w);
      // Never over the message at rest: step beside it.
      if (
        avoid &&
        x < avoid.x + avoid.w &&
        x + w > avoid.x &&
        y < avoid.y + avoid.h &&
        y + h > avoid.y
      )
        x = avoid.x + avoid.w + 8 + w <= L.W ? avoid.x + avoid.w + 8 : Math.max(0, avoid.x - 8 - w);
    } else {
      x = box.x;
      y = box.y + (box.h - h) / 2;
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
        rx: beat.actor === "factory" ? 3 : CAPH / 2,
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
    // A capsule near the stage's edge (the narrow layout's side channels) stays inside it.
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
  // A halt after the last beat: the story ends there, waiting on a person.
  var endHalt =
    DATA.halts.find(function (h) {
      return h.after && posOfBeat[h.after] === positions.length - 1;
    }) || null;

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
        return bt.id === (h.before || h.after);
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
    else if (cur === LAST) key = endHalt && !gates[endHalt.id] ? "halt:" + endHalt.id : "end";
    if (key === promptKey) return;
    promptKey = key;
    promptBox.textContent = "";
    promptBox.hidden = !key;
    if (!key) return;
    if (!h && cur === LAST && endHalt && !gates[endHalt.id]) h = endHalt;
    if (h) {
      promptBox.appendChild(node("p", null, "✋ The real process waits here. " + h.waitsOn));
      var row = node("div", "row");
      var gate = node("button", "t primary", h.gate);
      gate.type = "button";
      gate.setAttribute("data-gate", h.id);
      gate.addEventListener("click", function () {
        gates[h.id] = true;
        promptKey = "";
        if (h === endHalt) {
          update();
          say("A person reviewed the held item and merged. End of the story.");
        } else if (pendingCp(cur)) {
          update();
          var first = promptBox.querySelector(".choice");
          if (first) first.focus();
        } else stepForward();
      });
      row.appendChild(gate);
      row.appendChild(
        node(
          "span",
          "muted",
          h === endHalt ? "The story ends here." : "Next stays off until the gate opens.",
        ),
      );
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
        "End of the story: QA passed with one item held for a person, and the merge gate routed the pull request to a human merge. ",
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
      if (next === "auto") localStorage.removeItem("qa-end-to-end-theme");
      else localStorage.setItem("qa-end-to-end-theme", next);
    } catch (e) {
      /* opaque origin: the choice lasts for this visit */
    }
    paintTheme();
  });
  paintTheme();
})();
