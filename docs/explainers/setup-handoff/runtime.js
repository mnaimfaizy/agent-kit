(function () {
  "use strict";

  var DATA = JSON.parse(document.getElementById("setup-handoff-data").textContent);
  var MANIFEST = JSON.parse(document.getElementById("setup-handoff-manifest").textContent);
  var SVGNS = "http://www.w3.org/2000/svg";
  var css = getComputedStyle(document.documentElement);
  var MONO = css.getPropertyValue("--mono").trim();
  var SANS = css.getPropertyValue("--sans").trim();
  var ROW = 40,
    HEAD = 40,
    TH = 26,
    PADB = 8;
  var reduceQ = window.matchMedia("(prefers-reduced-motion: reduce)");

  var ZONE = {},
    EDGE = {};
  DATA.zones.forEach(function (z, i) {
    z.index = i;
    ZONE[z.id] = z;
  });
  DATA.edges.forEach(function (e) {
    EDGE[e.a + ">" + e.b] = e;
    EDGE[e.b + ">" + e.a] = e;
  });
  var TERMINAL = DATA.terminal || [];
  var ABSENT = DATA.absent || [];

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
  // A line that would overrun its box is squeezed to fit, never cut.
  function fit(t, s, font, max) {
    var w = t.getComputedTextLength ? t.getComputedTextLength() : textW(s, font);
    // Only a reader's own long path gets this far: keep both ends, elide the middle.
    if (w * 0.85 > max && s.length > 12) {
      var keep = Math.floor((s.length * max) / w / 2) - 1;
      while (keep > 3) {
        t.textContent = s.slice(0, keep) + "…" + s.slice(-keep);
        w = t.getComputedTextLength();
        if (w <= max) break;
        keep--;
      }
    }
    if (w > max) {
      t.setAttribute("textLength", Math.floor(max));
      t.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    return t;
  }
  function edgeFor(from, to) {
    var e = EDGE[from + ">" + to];
    if (!e) throw new Error("No drawn edge for " + from + " → " + to);
    return e;
  }
  function zoneHFor(initial) {
    return function (id) {
      // A zone this stage does not show (the sandbox has no GitHub zone) has no height.
      if (!initial[id]) return 0;
      var list = initial[id];
      var plain = list.filter(function (e) {
        return !e.tally;
      }).length;
      var tally = list.length - plain;
      return HEAD + plain * ROW + (tally ? TH + tally * ROW : 0) + PADB;
    };
  }
  var zoneH = zoneHFor(DATA.initial);
  function initialState(initial, edges) {
    return { zones: clone(initial || DATA.initial), edges: clone(edges || DATA.initialEdges) };
  }
  function applyDelta(state, delta) {
    (delta || []).forEach(function (d) {
      if (d.edge) {
        state.edges[d.edge] = d.value;
        return;
      }
      var list = state.zones[d.zone];
      var entry = list.find(function (e) {
        return e.key === d.key;
      });
      if (entry && d.value !== undefined) entry.value = d.value;
    });
  }
  function statusOf(state, id) {
    var s = (state.zones[id] || []).find(function (e) {
      return e.key === "status";
    });
    return s ? s.value : null;
  }
  function zoneGone(state, id) {
    return TERMINAL.indexOf(statusOf(state, id)) >= 0;
  }
  function zoneAbsent(state, id) {
    return ABSENT.indexOf(statusOf(state, id)) >= 0;
  }

  /*LAYOUT*/

  function pathLen(pts) {
    var t = 0;
    for (var i = 1; i < pts.length; i++)
      t += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return t;
  }
  function pointAt(pts, f) {
    var total = pathLen(pts),
      d = f * total;
    for (var j = 1; j < pts.length; j++) {
      var l = Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
      if (d <= l || j === pts.length - 1) {
        var k = l ? clamp(d / l, 0, 1) : 0;
        return [
          pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * k,
          pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * k,
        ];
      }
      d -= l;
    }
    return pts[pts.length - 1];
  }
  function ease(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
  function ptsAttr(pts) {
    return pts
      .map(function (q) {
        return q.join(",");
      })
      .join(" ");
  }

  // ---- Stage: draws edges, the missing edge, zones and the travelling message from a state ----
  function Stage(svg, opts) {
    this.svg = svg;
    this.opts = opts;
    this.uid = opts.uid;
    this.initial = opts.initial || DATA.initial;
    this.initialEdges = opts.initialEdges || DATA.initialEdges;
    this.zoneH = zoneHFor(this.initial);
    this.state = initialState(this.initial, this.initialEdges);
    this.focus = null;
    this.edge = null;
    this.msg = null;
    this.badge = null;
    this.changed = {};
    this.landing = null;
    this.anim = null;
    this.landTimer = null;
    var self = this;
    this.width = Math.floor(svg.parentNode.clientWidth) || 343;
    this.L = layout(this.width, this.zoneH);
    this.render();
    new ResizeObserver(function () {
      var w = Math.floor(svg.parentNode.clientWidth);
      if (w && w !== self.width) {
        self.width = w;
        self.L = layout(w, self.zoneH);
        self.render();
      }
    }).observe(svg.parentNode);
  }
  Stage.prototype.fresh = function () {
    return initialState(this.initial, this.initialEdges);
  };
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
    var defs = el("defs", {}, svg);
    var pat = el(
      "pattern",
      {
        id: this.uid + "-hatch",
        width: 6,
        height: 6,
        patternUnits: "userSpaceOnUse",
        patternTransform: "rotate(45)",
      },
      defs,
    );
    el("line", { class: "hatch-line", x1: 0, y1: 0, x2: 0, y2: 6 }, pat);
    var gN = el("g", { class: "noedge", "aria-hidden": "true" }, svg);
    var gE = el("g", { class: "edges" }, svg);
    var gZ = el("g", { class: "zones" }, svg);
    var gM = el("g", { class: "msgs" }, svg);
    this.drawNoEdge(gN);
    DATA.edges.forEach(function (e) {
      if (!L.edges[e.id]) return;
      var p = L.edges[e.id],
        st = self.state.edges[e.id] || "idle";
      var cls = "edge k-" + e.kind + " s-" + st + (self.edge === e.id ? " now" : "");
      el("polyline", { class: cls, "data-edge": e.id, points: ptsAttr(p.pts) }, gE);
      if (st === "gone") {
        var m = pointAt(p.pts, 0.5);
        var cg = el("g", { class: "cutmark" }, gE);
        el("circle", { cx: m[0], cy: m[1], r: 9, class: "cutbg" }, cg);
        txt(cg, "cuttext", m[0], m[1] + 4, "✕", "middle");
      }
    });
    DATA.zones.forEach(function (z) {
      if (L.zones[z.id]) self.drawZone(gZ, z);
    });
    if (this.msg) this.drawMsg(gM);
    if (refocus) {
      var again = svg.querySelector(refocus);
      if (again) again.focus();
      else svg.focus();
    }
  };
  // The hero: there is no edge between the two containers. It is drawn as a struck-out gap.
  Stage.prototype.drawNoEdge = function (layer) {
    var n = this.L.noEdge;
    el("polyline", { class: "nogap", points: ptsAttr(n.pts) }, layer);
    var m = n.mark;
    el("circle", { class: "nobg", cx: m[0], cy: m[1], r: 11 }, layer);
    txt(layer, "notext", m[0], m[1] + 4.5, "✕", "middle");
    if (this.L.mode === "two") {
      txt(layer, "nolabel", n.text[0], n.text[1], "no", "middle");
      txt(layer, "nolabel", n.text[0], n.text[1] + 15, "edge", "middle");
    } else txt(layer, "nolabel", n.text[0], n.text[1], DATA.noEdge, n.anchor);
  };
  Stage.prototype.drawZone = function (layer, z) {
    var r = this.L.zones[z.id],
      self = this,
      list = this.state.zones[z.id] || [];
    var gone = zoneGone(this.state, z.id),
      absent = zoneAbsent(this.state, z.id);
    var cls = "zone kind-" + z.kind + (gone ? " gone" : "") + (absent ? " absent" : "");
    if (this.focus) cls += this.focus.indexOf(z.id) >= 0 ? " active" : " recede";
    if (this.landing === z.id) cls += " land";
    var g = el("g", { class: cls, "data-zone": z.id }, layer);
    var rx = 10;
    el("rect", { class: "zbg", x: r.x, y: r.y, width: r.w, height: r.h, rx: rx }, g);
    if (gone)
      el(
        "rect",
        {
          class: "hatch",
          x: r.x + 2,
          y: r.y + 2,
          width: r.w - 4,
          height: r.h - 4,
          rx: rx,
          fill: "url(#" + self.uid + "-hatch)",
        },
        g,
      );
    var lx = r.x + 12,
      inner = r.w - 24;
    var head = z.label + (gone ? " ✕ removed" : absent ? " · not started" : "");
    fit(txt(g, "zlabel", lx, r.y + 25, head), head, "600 14px " + SANS, inner);
    if (z.role && textW(head, "600 14px " + SANS) + textW(z.role, "12px " + SANS) + 24 <= inner)
      txt(g, "zrole", r.x + r.w - 10, r.y + 25, z.role, "end");
    if (this.badge && this.badge.zone === z.id) {
      var bx = r.x + r.w - 14,
        by = r.y - 2;
      var bg = el("g", { class: "badge " + this.badge.outcome, "aria-hidden": "true" }, g);
      if (this.badge.outcome === "refused") {
        el(
          "path",
          {
            class: "bglyph",
            d:
              "M" +
              bx +
              " " +
              (by - 10) +
              " L" +
              (bx + 11) +
              " " +
              (by + 9) +
              " L" +
              (bx - 11) +
              " " +
              (by + 9) +
              " Z",
          },
          bg,
        );
        txt(bg, "btext", bx, by + 7, "!", "middle");
      } else {
        el("circle", { class: "bglyph", cx: bx, cy: by, r: 10 }, bg);
        txt(bg, "btext", bx, by + 4, "✓", "middle");
      }
    }
    var y = r.y + HEAD,
      headDone = false;
    list.forEach(function (e) {
      if (e.tally && !headDone) {
        headDone = true;
        el("line", { class: "tally-rule", x1: lx, y1: y + 6, x2: r.r - 12, y2: y + 6 }, g);
        var th = (self.opts.tallyHead || {})[z.id] || z.tallyHead || "";
        fit(txt(g, "thead", lx, y + 20, th), th, "600 11.5px " + SANS, inner);
        y += TH;
      }
      var term = e.key === "status" && TERMINAL.indexOf(e.value) >= 0;
      var ecls = "entry" + (e.tally ? " tally" : "");
      if (self.changed[z.id + ":" + e.key]) ecls += " changed";
      if (e.tally) {
        var v = String(e.value);
        if (v.indexOf("✓") === 0) ecls += " arrived";
        else if (v.indexOf("✕") === 0) ecls += " stayed";
        else if (v.indexOf("↺") === 0) ecls += " replaced";
      }
      var eg = el(
        "g",
        {
          class: ecls,
          role: "button",
          tabindex: "0",
          "data-open": "entry",
          "data-zone": z.id,
          "data-key": e.key,
          "aria-label": z.label + ", " + e.label + ": " + e.value + ". Open details.",
        },
        g,
      );
      el("rect", { class: "hit", x: r.x + 4, y: y, width: r.w - 8, height: ROW, rx: 6 }, eg);
      if (e.tally) {
        fit(txt(eg, "tlabel", lx, y + 16, e.label), e.label, "11.5px " + MONO, inner);
        fit(txt(eg, "tvalue", lx, y + 33, e.value), e.value, "600 11.5px " + SANS, inner);
      } else {
        fit(txt(eg, "elabel", lx, y + 15, e.label), e.label, "11px " + SANS, inner);
        var val = (term ? "✕ " : "") + e.value;
        fit(txt(eg, "evalue", lx, y + 32, val), val, "12px " + MONO, inner);
      }
      y += ROW;
    });
  };
  Stage.prototype.path = function (beat) {
    var e = edgeFor(beat.from, beat.to),
      pts = this.L.edges[e.id].pts;
    return e.a === beat.from ? pts : pts.slice().reverse();
  };
  // The travelling message is a compact token; its label is the capsule in the caption bar.
  Stage.prototype.drawMsg = function (layer) {
    var beat = this.msg.beat;
    var g = el(
      "g",
      {
        class: "msg" + (beat.outcome ? " " + beat.outcome : ""),
        role: "button",
        tabindex: "0",
        "data-open": "msg",
        "aria-label":
          "Message " +
          beat.msg +
          ", " +
          ZONE[beat.from].label +
          " to " +
          ZONE[beat.to].label +
          ". Open details.",
      },
      layer,
    );
    el("rect", { class: "hit", x: -20, y: -20, width: 40, height: 40, rx: 8 }, g);
    if (beat.outcome === "refused") {
      el("path", { class: "mtoken", d: "M0 -11 L11 8 L-11 8 Z" }, g);
      txt(g, "gtext", 0, 5.5, "!", "middle");
    } else {
      el("rect", { class: "mtoken", x: -11, y: -8, width: 22, height: 16, rx: 3 }, g);
      if (beat.outcome === "ok") txt(g, "gtext", 0, 4, "✓", "middle");
    }
    this.msgG = g;
    this.placeMsg();
  };
  Stage.prototype.placeMsg = function () {
    if (!this.msgG || !this.msg) return;
    var pt = pointAt(this.path(this.msg.beat), this.msg.f);
    this.msgG.setAttribute(
      "transform",
      "translate(" + pt[0].toFixed(1) + "," + pt[1].toFixed(1) + ")",
    );
  };
  Stage.prototype.setBeat = function (beat) {
    this.focus = beat.in ? [beat.in] : [beat.from, beat.to];
    this.edge = beat.in ? null : edgeFor(beat.from, beat.to).id;
    this.badge = null;
  };
  Stage.prototype.mark = function (beat) {
    var self = this;
    (beat.delta || []).forEach(function (d) {
      if (d.zone) self.changed[d.zone + ":" + d.key] = true;
    });
    (beat.marks || []).forEach(function (k) {
      self.changed[k] = true;
    });
    if (beat.in && beat.outcome) this.badge = { zone: beat.in, outcome: beat.outcome };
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
    this.msg = null;
    this.badge = null;
    if (beat) {
      this.setBeat(beat);
      this.mark(beat);
    } else {
      this.focus = null;
      this.edge = null;
    }
    this.render();
  };
  Stage.prototype.land = function (beat, done) {
    var self = this;
    applyDelta(this.state, beat.delta);
    if (beat.land) beat.land();
    this.mark(beat);
    this.landing = beat.in || beat.to;
    this.msg = null;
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
    if (beat.in || !(ms > 0)) {
      this.msg = null;
      this.land(beat, done);
      return;
    }
    this.msg = { beat: beat, f: 0 };
    this.render();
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
  Stage.prototype.zoneRect = function (id) {
    return this.L.zones[id];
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
        node("p", "kind", ZONE[beat.from].label + " → " + ZONE[beat.to].label),
        beat.caption ? node("p", null, beat.caption) : null,
        d.shape ? node("pre", null, d.shape) : null,
        d.note ? node("p", null, d.note) : null,
        beat.refs ? refsNode(beat.refs) : null,
      ],
      resolve,
    );
  }
  function inspectEntry(stage, zone, key, resolve) {
    var entry = (stage.state.zones[zone] || []).find(function (e) {
      return e.key === key;
    });
    if (!entry) return;
    var rec = DATA.inspect[zone + ":" + key] ||
      DATA.inspect["write:" + key] || { title: entry.label, shape: "", refs: [] };
    openInspector(
      rec.title,
      [
        node("p", "kind", ZONE[zone].label + " · " + entry.label),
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
            return stage.svg.querySelector('[data-open="msg"]') || stage.svg;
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
  var story = new Stage(document.getElementById("story-stage"), { uid: "st" });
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
    speed = 1,
    follow = false;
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
  function stateAt(p) {
    var s = initialState();
    for (var i = 0; i <= p; i++) if (positions[i].beat) applyDelta(s, positions[i].beat.delta);
    return s;
  }
  function travelMs() {
    return reduceQ.matches ? 0 : 600 / speed;
  }
  function dwellMs() {
    return 1500 / speed;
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
  var capMsg = document.getElementById("cap-msg");
  var capRoute = document.getElementById("cap-route");
  var capText = document.getElementById("cap-text");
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
    b.textContent =
      ci + 1 + " · " + ch.title + (ch.optional ? " (optional)" : "") + (halted ? " ✋" : "");
    b.addEventListener("click", function () {
      jump(chStart[ci]);
    });
    rail.appendChild(b);
    return b;
  });

  function routeOf(b) {
    return b.in ? "in " + ZONE[b.in].label : ZONE[b.from].label + " → " + ZONE[b.to].label;
  }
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
    say("Beat " + pos.n + " of " + ch.beats.length + ". " + routeOf(b) + ": " + b.caption);
  }
  function paintCaption() {
    var pos = positions[cur],
      b = pos.beat,
      ch = DATA.chapters[pos.ci];
    if (!b) {
      capMsg.hidden = true;
      capRoute.textContent = "Chapter " + (pos.ci + 1);
      capText.textContent = ch.settles;
      return;
    }
    capRoute.textContent = pos.ci + 1 + "." + pos.n + " · " + routeOf(b);
    capText.textContent = b.caption;
    if (b.msg) {
      capMsg.hidden = false;
      capMsg.textContent =
        (b.outcome === "ok" ? "✓ " : b.outcome === "refused" ? "! " : "") + b.msg;
      capMsg.setAttribute("aria-label", "Message " + b.msg + ", " + routeOf(b) + ". Open details.");
    } else capMsg.hidden = true;
  }
  capMsg.addEventListener("click", function () {
    var b = positions[cur].beat;
    if (b && b.msg)
      inspectMessage(b, function () {
        return capMsg;
      });
  });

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
    if (cp && !h) {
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
            (done.choice === cp.correct ? "" : cp.choices[cp.correct] + ". ") + cp.why,
          ),
        );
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
      var end = node("p", null, "End of the story. ");
      var a = node("a", null, "Check your own paths in the sandbox: will it cross?");
      a.href = "#sandbox";
      end.appendChild(a);
      promptBox.appendChild(end);
    }
  }

  function followZone() {
    if (!follow) return;
    var b = positions[cur].beat;
    if (!b) return;
    var id = b.in || b.to,
      z = story.zoneRect(id);
    if (!z) return;
    var top = story.svg.getBoundingClientRect().top + z.y,
      bottom = top + z.h;
    var vh = window.innerHeight,
      bar = 190;
    if (top < 8 || bottom > vh - bar)
      window.scrollBy({
        top: top - Math.max(8, (vh - bar - z.h) / 2),
        behavior: reduceQ.matches ? "auto" : "smooth",
      });
  }

  function update() {
    var pos = positions[cur],
      ch = DATA.chapters[pos.ci];
    chips.forEach(function (b, i) {
      b.setAttribute("aria-current", i === pos.ci ? "step" : "false");
    });
    chapterLine.textContent = "";
    chapterLine.appendChild(node("b", null, "Chapter " + (pos.ci + 1) + " · " + ch.title));
    chapterLine.appendChild(document.createTextNode(" — settles: " + ch.settles));
    if (ch.optional) {
      chapterLine.appendChild(node("br"));
      chapterLine.appendChild(node("span", "opt", ch.optional));
    }
    backBtn.disabled = cur === 0;
    var h = blocked(cur);
    nextBtn.disabled = !canGo();
    nextBtn.textContent = h ? "Next ✋" : "Next";
    nextWhy.textContent = h ? "Next is off: the process waits at the halt." : "";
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
    paintCaption();
    renderPrompt();
  }

  function show(p) {
    story.cancel();
    busy = false;
    cur = p;
    story.show(stateAt(p), positions[p].beat);
    update();
    announce();
    followZone();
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
    followZone();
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
    follow = true;
    playing = true;
    update();
    if (!busy) stepForward();
  }
  function back() {
    pause();
    follow = true;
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
    follow = true;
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
        follow = true;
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
      follow = false;
      jump(p);
      var box = story.svg.getBoundingClientRect();
      if (box.bottom < 0 || box.top > window.innerHeight)
        document
          .getElementById("story")
          .scrollIntoView({ block: "start", behavior: reduceQ.matches ? "auto" : "smooth" });
    });
  });
  document.getElementById("open-all").addEventListener("change", function (e) {
    logEl.classList.toggle("details-open", e.target.checked);
  });

  show(0);

  // ---- Sandbox: "Will it cross?" ---------------------------------------------------------------
  // A model of the path rules in carry.mjs, read from the manifest (the values the page's checker
  // compares with the source), not the Launcher.
  var PATH_RE = new RegExp(MANIFEST.setupPathPattern);
  var REFUSED = MANIFEST.setupPathsRefusedSystem;
  var IN_HOME = MANIFEST.setupPathsRefusedInHome;
  var RULES = DATA.sandbox.rules;
  function within(path, folder) {
    return path === folder || path.indexOf(folder + "/") === 0;
  }
  function refusedBy(path) {
    var sys = REFUSED.find(function (p) {
      return within(path, p) || within(p, path);
    });
    if (sys !== undefined) return sys;
    if (path === "/home") return "/home/<name>/.config";
    var home = /^\/(root|home\/[^/]+)(\/|$)/.exec(path);
    if (home === null) return null;
    var folder = "/" + home[1];
    if (path === folder) return folder + "/.config";
    var rest = path.slice(folder.length + 1);
    var entry = IN_HOME.find(function (e) {
      return within(rest, e) || within(e, rest);
    });
    return entry === undefined ? null : folder + "/" + entry;
  }
  function declared(text) {
    var paths = [];
    var lines = text.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw) continue;
      var path = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
      var parts = path.split("/").slice(1);
      if (
        !PATH_RE.test(path) ||
        parts.some(function (p) {
          return p === "." || p === "..";
        })
      )
        return {
          error:
            "--setup-paths takes absolute paths of letters, digits and ._@+- with no . or .. part, got “" +
            raw +
            "”",
          rule: 0,
        };
      var r = refusedBy(path);
      if (r !== null)
        return {
          error:
            "--setup-paths refuses " +
            path +
            ": it is, lies under or holds " +
            r +
            ", which setup may not hand the agent",
          rule: 1,
        };
      paths.push(path);
    }
    var uniq = paths
      .filter(function (p, i) {
        return paths.indexOf(p) === i;
      })
      .sort();
    var kept = uniq.filter(function (p) {
      return !uniq.some(function (q) {
        return q !== p && within(p, q);
      });
    });
    var folded = uniq.filter(function (p) {
      return kept.indexOf(p) < 0;
    });
    return { paths: kept, folded: folded };
  }
  // The restore's clearing (find -path './X' -o -path '*/X', pruned and removed): a workspace
  // path that is, ends with, or lies under a listed entry, at any depth.
  function listedIn(path, list) {
    var walled = "/" + path.slice("/workspace/".length) + "/";
    return list.some(function (entry) {
      return walled.indexOf("/" + entry + "/") >= 0;
    });
  }
  /** Where a written path ends up, given the declared paths. */
  function verdictOf(path, paths) {
    if (within(path, "/workspace/.git"))
      return {
        kind: "stayed",
        text: "✕ does not cross",
        rule: 3,
        why: "It lies under /workspace/.git: the archive excludes it, and .git/ is made again from the checkout's commit.",
      };
    if (within(path, "/workspace")) {
      if (path !== "/workspace" && listedIn(path, MANIFEST.claudeCodeCheckoutConfig))
        return {
          kind: "removed",
          text: "✕ crosses, then removed; the copy never has it",
          rule: 7,
          why: "It is, ends with or lies under one of Claude Code's checkout config paths. It crosses with the workspace; the restore removes it at any depth, and the copy of the checkout withholds harness config, so nothing is put back.",
        };
      if (path !== "/workspace" && listedIn(path, MANIFEST.claudeCodeInstructionFiles))
        return {
          kind: "replaced",
          text: "↺ crosses, then removed; the trusted commit's copy is put back where it has one",
          rule: 4,
          why: "It is, ends with or lies under one of Claude Code's instruction files. It crosses with the workspace; the restore removes it at any depth, then copies the checkout back, whose instruction files are the trusted commit's. Where that commit has none at this path, the agent finds nothing here.",
        };
      return {
        kind: "arrived",
        text: "✓ crosses; if the checkout tracks this file, the checkout's copy replaces it",
        rule: 3,
        why: "It lies in the workspace, which crosses without .git/, and the restore's clearing does not touch it. The restore then copies the checkout in again: a file the checkout tracks gets the checkout's copy back, while untracked output (dependency folders, build output) keeps setup's content.",
      };
    }
    var root = paths.find(function (p) {
      return within(path, p);
    });
    if (root !== undefined)
      return {
        kind: "arrived",
        text: "✓ crosses",
        rule: 5,
        why: "It lies under the declared path " + root + ".",
      };
    var r = refusedBy(path);
    return {
      kind: "stayed",
      text: "✕ does not cross",
      rule: 5,
      why:
        "It is neither in the workspace nor under a declared path" +
        (r ? "; and it could not be declared: it is, lies under or holds " + r + "." : "."),
    };
  }

  var sbInitial = {
    launcher: [
      { key: "commit", label: "the checkout's commit", value: "workspace.tar + base.pack" },
      { key: "archive", label: "setup archive", value: "none" },
      { key: "paths", label: "setup_paths (declared)", value: "—" },
    ],
    setup: [
      { key: "status", label: "status", value: "not started" },
      { key: "workspace", label: "/workspace", value: "—" },
      { key: "w0", label: "(the path you type)", value: "—", tally: true },
    ],
    agent: [
      { key: "status", label: "status", value: "absent" },
      { key: "workspace", label: "/workspace", value: "—" },
      { key: "paths", label: "declared paths", value: "—" },
      { key: "w0", label: "(the path you type)", value: "—", tally: true },
    ],
  };
  var sbStage = new Stage(document.getElementById("sandbox-stage"), {
    uid: "sb",
    initial: sbInitial,
    initialEdges: { "launcher-setup": "idle", "launcher-agent": "off" },
    tallyHead: { setup: "Setup wrote:", agent: "Of what setup wrote:" },
  });
  wireStage(sbStage);
  var sbLog = document.getElementById("sb-log");
  var sbNow = document.getElementById("sb-now");
  var sbPath = document.getElementById("sb-path");
  var sbPaths = document.getElementById("sb-paths");
  var sbCheck = document.getElementById("sb-check");
  var sbReset = document.getElementById("sb-reset");
  var sbBusy = false;
  var DEFAULT_PATH = sbPath.value,
    DEFAULT_PATHS = sbPaths.value;
  function setEntry(zone, key, value, label) {
    var e = sbStage.state.zones[zone].find(function (x) {
      return x.key === key;
    });
    if (!e) return;
    if (value !== undefined) e.value = value;
    if (label !== undefined) e.label = label;
  }
  function hop(from, to, msg, outcome, mutate, marks, shape) {
    return {
      from: from,
      to: to,
      msg: msg,
      outcome: outcome,
      marks: marks || [],
      land: mutate || null,
      detail: { shape: shape || "" },
    };
  }
  function local(zone, outcome, mutate, marks) {
    return { in: zone, outcome: outcome, marks: marks || [], land: mutate || null };
  }
  function routeOf(b) {
    return b.in ? "in " + ZONE[b.in].label : ZONE[b.from].label + " → " + ZONE[b.to].label;
  }
  function plan(pathText, pathsText) {
    var flags = declared(pathsText);
    if (flags.error)
      return {
        hops: [
          local(
            "launcher",
            "refused",
            function () {
              setEntry("launcher", "paths", "refused: the run fails");
            },
            ["launcher:paths"],
          ),
        ],
        glyph: "refused",
        head: "! Refused at the flag.",
        lines: [flags.error + ". The run fails before any sandbox starts."],
        rule: RULES[flags.rule],
      };
    var raw = pathText.trim();
    var written = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
    if (
      written.charAt(0) !== "/" ||
      written
        .split("/")
        .slice(1)
        .some(function (p) {
          return p === "" || p === "." || p === "..";
        })
    )
      return {
        hops: [],
        glyph: "refused",
        head: "Type an absolute path of plain names, such as /root/.cache/ms-playwright.",
        lines: [],
        rule: null,
      };
    var v = verdictOf(written, flags.paths);
    var skipped = flags.paths.filter(function (p) {
      return !within(written, p);
    });
    var made = flags.paths.filter(function (p) {
      return within(written, p);
    });
    var hops = [
      local(
        "launcher",
        null,
        function () {
          setEntry("launcher", "paths", flags.paths.length ? flags.paths.join(", ") : "none");
        },
        ["launcher:paths"],
      ),
      hop("launcher", "setup", "workspace.tar", null, function () {
        setEntry("setup", "status", "running");
        setEntry("setup", "workspace", "the commit's files");
      }),
      local(
        "setup",
        null,
        function () {
          setEntry("setup", "w0", "written", written);
          setEntry("agent", "w0", "—", written);
        },
        ["setup:w0"],
      ),
      hop("launcher", "setup", "tar -c"),
      hop("setup", "launcher", "setup.tar", null, function () {
        setEntry("launcher", "archive", "received");
      }),
      local(
        "launcher",
        "ok",
        function () {
          setEntry(
            "launcher",
            "archive",
            skipped.length ? "checked; skipped " + skipped.length : "checked",
          );
        },
        ["launcher:archive"],
      ),
      local(
        "setup",
        null,
        function () {
          setEntry("setup", "status", "removed");
          sbStage.state.edges["launcher-setup"] = "gone";
        },
        ["setup:status"],
      ),
      local(
        "agent",
        null,
        function () {
          setEntry("agent", "status", "started");
          sbStage.state.edges["launcher-agent"] = "idle";
        },
        ["agent:status"],
      ),
      hop(
        "launcher",
        "agent",
        "setup.tar (checked)",
        v.kind === "stayed" ? null : "ok",
        function () {
          setEntry("agent", "workspace", "the commit's files + what crossed");
          setEntry("agent", "paths", made.length ? made.join(", ") : "none");
          setEntry(
            "agent",
            "w0",
            v.kind === "replaced" || v.kind === "removed" ? "arrived: setup's text" : v.text,
          );
        },
        ["agent:w0", "agent:paths"],
      ),
    ];
    if (v.kind === "replaced" || v.kind === "removed")
      hops.push(
        local(
          "agent",
          null,
          function () {
            setEntry("agent", "w0", v.text);
            setEntry("agent", "workspace", "restored");
          },
          ["agent:w0"],
        ),
      );
    var lines = [v.why];
    flags.folded.forEach(function (p) {
      lines.push("Folded: " + p + " lies under another declared path.");
    });
    skipped.forEach(function (p) {
      lines.push(
        "Reported and skipped: setup made nothing at " + p + ", so nothing of it crosses.",
      );
    });
    return {
      hops: hops,
      glyph: v.kind,
      head: written + ": " + v.text.replace(/^[✓✕↺] /, "") + ".",
      lines: lines,
      rule: RULES[v.rule],
      extra: skipped.length ? RULES[6] : null,
    };
  }
  function logEntry(p) {
    var li = node("li");
    var gl = { arrived: "✓", replaced: "↺", stayed: "✕", removed: "✕", refused: "!" }[p.glyph];
    var g = node("span", "glyph " + (p.glyph === "removed" ? "stayed" : p.glyph), gl);
    g.setAttribute("aria-hidden", "true");
    li.appendChild(g);
    var body = node("div");
    body.appendChild(node("strong", null, p.head));
    p.lines.forEach(function (l) {
      body.appendChild(node("p", null, l));
    });
    [p.rule, p.extra].forEach(function (r) {
      if (!r) return;
      var rp = node("p", "muted", "Rule: " + r.rule + " ");
      r.refs.forEach(function (ref, i) {
        if (i) rp.appendChild(document.createTextNode(", "));
        rp.appendChild(node("code", null, ref));
      });
      body.appendChild(rp);
    });
    li.appendChild(body);
    sbLog.insertBefore(li, sbLog.firstChild);
  }
  function sbRun() {
    if (sbBusy) return;
    var p = plan(sbPath.value, sbPaths.value);
    sbStage.show(sbStage.fresh(), null);
    if (!p.hops.length) {
      logEntry(p);
      return;
    }
    sbBusy = true;
    sbCheck.disabled = true;
    var i = 0;
    var ms = reduceQ.matches ? 0 : 280;
    (function nextHop() {
      if (i >= p.hops.length) {
        logEntry(p);
        sbNow.textContent = "";
        sbBusy = false;
        sbCheck.disabled = false;
        return;
      }
      var h = p.hops[i++];
      sbNow.textContent = routeOf(h) + (h.msg ? ": " + h.msg : "");
      sbStage.playBeat(h, ms, function () {
        setTimeout(nextHop, ms ? 140 : 0);
      });
    })();
  }
  sbCheck.addEventListener("click", sbRun);
  document.getElementById("sb-form").addEventListener("submit", function (e) {
    e.preventDefault();
    sbRun();
  });
  sbReset.addEventListener("click", function () {
    if (sbBusy) return;
    sbPath.value = DEFAULT_PATH;
    sbPaths.value = DEFAULT_PATHS;
    sbLog.textContent = "";
    sbStage.show(sbStage.fresh(), null);
  });
  var sbEx = document.getElementById("sb-examples");
  DATA.sandbox.examples.forEach(function (x) {
    var b = node("button", "t ex", x);
    b.type = "button";
    b.addEventListener("click", function () {
      sbPath.value = x;
      sbPath.focus();
    });
    sbEx.appendChild(b);
  });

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
      if (next === "auto") localStorage.removeItem("setup-handoff-theme");
      else localStorage.setItem("setup-handoff-theme", next);
    } catch (e) {
      /* opaque origin: the choice lasts for this visit */
    }
    paintTheme();
  });
  paintTheme();

  /*HOOK*/
})();
