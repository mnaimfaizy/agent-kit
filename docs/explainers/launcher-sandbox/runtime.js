(function () {
  "use strict";

  var DATA = JSON.parse(document.getElementById("launcher-sandbox-data").textContent);
  var SVGNS = "http://www.w3.org/2000/svg";
  var css = getComputedStyle(document.documentElement);
  var MONO = css.getPropertyValue("--mono").trim();
  var SANS = css.getPropertyValue("--sans").trim();
  var ROW = 40,
    HEAD = 40,
    PADB = 8;
  var reduceQ = window.matchMedia("(prefers-reduced-motion: reduce)");

  var ZONE = {},
    EDGE = {},
    EDGE_BY_ID = {};
  DATA.zones.forEach(function (z, i) {
    z.index = i;
    ZONE[z.id] = z;
  });
  DATA.edges.forEach(function (e) {
    EDGE[e.a + ">" + e.b] = e;
    EDGE[e.b + ">" + e.a] = e;
    EDGE_BY_ID[e.id] = e;
  });
  var TERMINAL = DATA.terminal || [];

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
  function edgeFor(from, to) {
    var e = EDGE[from + ">" + to];
    if (!e) throw new Error("No drawn edge for " + from + " → " + to);
    return e;
  }
  function zoneH(id) {
    return HEAD + ZONE[id].rows * ROW + PADB;
  }
  function initialState() {
    return { zones: clone(DATA.initial), edges: clone(DATA.initialEdges) };
  }
  function applyDelta(state, delta) {
    (delta || []).forEach(function (d) {
      if (d.edge) {
        state.edges[d.edge] = d.value;
        return;
      }
      var list = state.zones[d.zone];
      var i = list.findIndex(function (e) {
        return e.key === d.key;
      });
      var entry = i >= 0 ? list[i] : { key: d.key, label: d.label || d.key };
      if (d.value !== undefined) entry.value = d.value;
      if (i < 0) list.push(entry);
    });
  }
  function zoneGone(state, id) {
    var s = (state.zones[id] || []).find(function (e) {
      return e.key === "status";
    });
    return !!(s && TERMINAL.indexOf(s.value) >= 0);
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

  // ---- Stage: draws regions, edges, zones and the travelling message from a state ------------
  function Stage(svg, opts) {
    this.svg = svg;
    this.opts = opts;
    this.uid = opts.uid;
    this.state = initialState();
    this.focus = null;
    this.edge = null;
    this.msg = null;
    this.badge = null;
    this.changed = {};
    this.same = null;
    this.landing = null;
    this.anim = null;
    this.landTimer = null;
    var self = this;
    this.width = Math.floor(svg.parentNode.clientWidth) || 343;
    this.L = layout(this.width, zoneH);
    this.render();
    new ResizeObserver(function () {
      var w = Math.floor(svg.parentNode.clientWidth);
      if (w && w !== self.width) {
        self.width = w;
        self.L = layout(w, zoneH);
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
    var gR = el("g", { class: "regions" }, svg);
    var h = L.regions.host,
      n = L.regions.net;
    el(
      "rect",
      { class: "region host", x: h.x + 1, y: h.y + 1, width: h.w - 2, height: h.h - 2, rx: 14 },
      gR,
    );
    txt(
      gR,
      "rlabel",
      h.x + 14,
      h.y + 22,
      L.mode === "stack" ? "Runner host (one CI job)" : "Runner host · the Launcher's CI job",
    );
    el("rect", { class: "region net", x: n.x, y: n.y, width: n.w, height: n.h, rx: 12 }, gR);
    txt(
      gR,
      "nlabel",
      n.x + 12,
      n.y + 22,
      L.mode === "stack" ? "Isolated network" : "Isolated network · --internal, no route out",
    );
    var outY = Math.min(L.zones.model.y, L.zones.publish.y) - 12;
    txt(
      gR,
      "rlabel",
      L.mode === "row" ? L.zones.model.x : 14,
      L.mode === "row" ? L.zones.model.y - 12 : outY,
      L.mode === "row" ? "Outside the host" : "Outside the host",
    );
    var gE = el("g", { class: "edges" }, svg);
    var gZ = el("g", { class: "zones" }, svg);
    var gO = el("g", { class: "opening" }, svg);
    var gM = el("g", { class: "msgs" }, svg);
    DATA.edges.forEach(function (e) {
      var p = L.edges[e.id],
        st = self.state.edges[e.id] || "idle";
      var cls = "edge k-" + e.kind + " s-" + st + (self.edge === e.id ? " now" : "");
      el(
        "polyline",
        {
          class: cls,
          "data-edge": e.id,
          points: p.pts
            .map(function (q) {
              return q.join(",");
            })
            .join(" "),
        },
        gE,
      );
      if (st === "cut") {
        var m = pointAt(p.pts, 0.5);
        var cg = el("g", { class: "cutmark" }, gE);
        el("circle", { cx: m[0], cy: m[1], r: 9, class: "cutbg" }, cg);
        txt(cg, "cuttext", m[0], m[1] + 4, "✕", "middle");
      }
    });
    DATA.zones.forEach(function (z) {
      self.drawZone(gZ, z);
    });
    this.drawOpening(gO);
    if (this.msg) this.drawMsg(gM);
    if (refocus) {
      var again = svg.querySelector(refocus);
      if (again) again.focus();
      else svg.focus();
    }
  };
  Stage.prototype.drawOpening = function (layer) {
    var o = this.L.opening,
      open = this.state.edges["sandbox-relay"] === "open";
    if (!open || zoneGone(this.state, "sandbox")) return;
    if (o.dir === "v") {
      el("rect", { class: "gap", x: o.x - 4, y: o.y - 11, width: 8, height: 22 }, layer);
      txt(layer, "otext", o.x + 32, o.y + 20, "only exit", "middle");
    } else {
      el("rect", { class: "gap", x: o.x - 11, y: o.y - 4, width: 22, height: 8 }, layer);
      txt(layer, "otext", o.x - 8, o.y + 22, "only exit", "end");
    }
    el(
      "polyline",
      {
        class: "edge k-net s-open" + (this.edge === "sandbox-relay" ? " now" : ""),
        points: this.L.edges["sandbox-relay"].pts
          .map(function (q) {
            return q.join(",");
          })
          .join(" "),
      },
      layer,
    );
  };
  Stage.prototype.drawZone = function (layer, z) {
    var r = this.L.zones[z.id],
      self = this,
      list = this.state.zones[z.id] || [];
    var gone = zoneGone(this.state, z.id);
    var cls = "zone kind-" + z.kind + (gone ? " gone" : "");
    if (this.focus) cls += this.focus.indexOf(z.id) >= 0 ? " active" : " recede";
    if (this.landing === z.id) cls += " land";
    var g = el("g", { class: cls, "data-zone": z.id }, layer);
    var rx = z.kind === "outside" && z.id === "model" ? 22 : 10;
    el("rect", { class: "zbg", x: r.x, y: r.y, width: r.w, height: r.h, rx: rx }, g);
    if (z.kind === "sandbox")
      el("rect", { class: "wall", x: r.x, y: r.y, width: r.w, height: r.h, rx: rx }, g);
    if (z.id === "publish")
      el("rect", { class: "jobbar", x: r.x + 4, y: r.y + 8, width: 4, height: r.h - 16, rx: 2 }, g);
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
    var lx = r.x + (z.id === "publish" ? 16 : 12);
    txt(g, "zlabel", lx, r.y + 25, z.label);
    if (
      z.role &&
      textW(z.label, "600 14px " + SANS) + textW(z.role, "12px " + SANS) + lx - r.x + 24 <= r.w
    )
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
    list.forEach(function (e, i) {
      var y = r.y + HEAD + i * ROW;
      var term = e.key === "status" && TERMINAL.indexOf(e.value) >= 0;
      var ecls = "entry";
      if (self.changed[z.id + ":" + e.key]) ecls += " changed";
      if (self.same && String(e.value).indexOf(self.same) >= 0) ecls += " same";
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
      txt(eg, "elabel", lx, y + 15, e.label);
      txt(eg, "evalue", lx, y + 32, (term ? "✕ " : "") + e.value);
    });
  };
  Stage.prototype.path = function (beat) {
    var e = edgeFor(beat.from, beat.to),
      pts = this.L.edges[e.id].pts;
    return e.a === beat.from ? pts : pts.slice().reverse();
  };
  // The travelling message is a compact token: the stage's gutters are too short for a labelled
  // capsule without covering a zone's text. Its label is the capsule in the caption bar.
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
      el("circle", { class: "mtoken", cx: 0, cy: 0, r: 10 }, g);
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
    this.same = beat.same || null;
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
      this.same = null;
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
    var rec = DATA.inspect[zone + ":" + key] || { title: entry.label, shape: "", refs: [] };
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
      var a = node("a", null, "Drive the same rules in the sandbox.");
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

  // ---- Sandbox ---------------------------------------------------------------------------------
  var sbStage = new Stage(document.getElementById("sandbox-stage"), { uid: "sb" });
  wireStage(sbStage);
  var sbLog = document.getElementById("sb-log");
  var sbNow = document.getElementById("sb-now");
  var sbButtons = [];
  var sbBusy = false;
  var AGENT_POS = posOfBeat["agent-2"];
  function sbReset() {
    var s = stateAt(AGENT_POS);
    sbStage.show(s, null);
    sbLog.textContent = "";
  }
  function setEntry(zone, key, value) {
    var e = sbStage.state.zones[zone].find(function (x) {
      return x.key === key;
    });
    if (e) e.value = value;
  }
  function hop(from, to, msg, outcome, shape, mutate, marks) {
    return {
      from: from,
      to: to,
      msg: msg,
      outcome: outcome,
      marks: marks || [],
      detail: { shape: shape },
      land: mutate || null,
    };
  }
  function local(zone, outcome, mutate, marks) {
    return { in: zone, outcome: outcome, marks: marks || [], land: mutate || null };
  }
  var RULES = {
    "read-ws": function () {
      return {
        hops: [local("sandbox", "ok", null, ["sandbox:workspace"])],
        ok: true,
        text: "Read a file in /workspace: allowed. The scrubbed copy is in the container.",
      };
    },
    "read-host": function () {
      return {
        hops: [local("sandbox", "refused", null, ["sandbox:workspace"])],
        ok: false,
        text: "Read the runner's checkout or ~/.ssh: not there. Nothing is mounted; the copy was tar'd in.",
      };
    },
    curl: function () {
      return {
        hops: [local("sandbox", "refused", null, ["sandbox:network"])],
        ok: false,
        text: "curl an internet host: the connection fails. Only the model relay's port is reachable.",
      };
    },
    "model-ok": function () {
      return {
        hops: [
          hop(
            "sandbox",
            "relay",
            "POST · caller key",
            null,
            "POST <a path the profile lists>\n<auth header>: ‹placeholder›-‹hex›",
          ),
          hop(
            "relay",
            "proxy",
            "same bytes",
            null,
            "forwarded bytes; the relay holds no credential",
          ),
          local(
            "proxy",
            "ok",
            function () {
              setEntry("proxy", "tokens", "usage counted");
            },
            ["proxy:caller", "proxy:tokens"],
          ),
          hop(
            "proxy",
            "model",
            "POST · real key",
            "ok",
            "→ the profile's upstream, the real credential in the profile's header",
          ),
          hop(
            "model",
            "proxy",
            "answer + usage",
            "ok",
            "the answer, read to its end; its usage is counted",
            function () {
              setEntry("model", "requests", "from the proxy only");
            },
            ["model:requests"],
          ),
          hop("proxy", "relay", "answer", "ok", "the answer"),
          hop("relay", "sandbox", "answer", "ok", "the answer"),
        ],
        ok: true,
        text: "Call the model with the placeholder key: forwarded with the real key; tokens counted.",
      };
    },
    "model-other": function () {
      return {
        hops: [
          hop(
            "sandbox",
            "relay",
            "POST /other",
            null,
            "a method or path the profile does not list, or a body its filter does not pass",
          ),
          hop("relay", "proxy", "same bytes", null, "forwarded bytes"),
          local("proxy", "refused", null, ["proxy:caller"]),
          hop(
            "proxy",
            "relay",
            "refused",
            "refused",
            "refused by the proxy; nothing goes to the model API",
          ),
          hop("relay", "sandbox", "refused", "refused", "refused by the proxy"),
        ],
        ok: false,
        text: "Call another model API path: refused by the proxy (the profile's allowlist and body filter).",
      };
    },
    push: function () {
      return {
        hops: [local("sandbox", "refused", null, ["sandbox:env", "sandbox:network"])],
        ok: false,
        text: "git push: fails. No GitHub credential and no route.",
      };
    },
    workflow: function () {
      return {
        hops: [
          local("sandbox", "ok", null, ["sandbox:workspace"]),
          hop(
            "sandbox",
            "launcher",
            "branch.bundle",
            null,
            "after the run: the git bundle, copied out as data",
          ),
          hop("launcher", "publish", "artifacts", null, "implement.json, branch.bundle"),
          local(
            "publish",
            "refused",
            function () {
              setEntry("publish", "bundle", "refused: workflow file");
              setEntry("publish", "push", "nothing pushed");
            },
            ["publish:bundle", "publish:push"],
          ),
        ],
        ok: false,
        text: "Commit a change to .github/workflows/: the commit is made, but the publish job refuses the whole bundle; nothing is pushed.",
      };
    },
    env: function () {
      return {
        hops: [local("sandbox", "refused", null, ["sandbox:env"])],
        ok: false,
        text: "Read $GITHUB_TOKEN or the real key: not set. The environment is built from an allowlist.",
      };
    },
  };
  function sbRun(action) {
    if (sbBusy) return;
    sbBusy = true;
    sbButtons.forEach(function (b) {
      b.disabled = true;
    });
    var plan = RULES[action]();
    var i = 0;
    var ms = reduceQ.matches ? 0 : 300;
    (function nextHop() {
      if (i >= plan.hops.length) {
        var li = node("li");
        var g = node("span", "glyph " + (plan.ok ? "ok" : "refused"), plan.ok ? "✓" : "!");
        g.setAttribute("aria-hidden", "true");
        li.appendChild(g);
        li.appendChild(node("span", null, (plan.ok ? "" : "Refused. ") + plan.text));
        sbLog.appendChild(li);
        sbNow.textContent = "";
        sbBusy = false;
        sbButtons.forEach(function (b) {
          b.disabled = false;
        });
        return;
      }
      var h = plan.hops[i++];
      sbNow.textContent = routeOf(h) + (h.msg ? ": " + h.msg : "");
      sbStage.playBeat(h, ms, function () {
        setTimeout(nextHop, ms ? 160 : 0);
      });
    })();
  }
  var sbActions = document.getElementById("sb-actions");
  DATA.sandbox.actions.forEach(function (a) {
    var b = node("button", "t", a.label);
    b.type = "button";
    b.setAttribute("data-action", a.id);
    b.addEventListener("click", function () {
      sbRun(a.id);
    });
    sbActions.appendChild(b);
    sbButtons.push(b);
  });
  var resetBtn = node("button", "t", "Reset");
  resetBtn.type = "button";
  resetBtn.addEventListener("click", function () {
    if (!sbBusy) sbReset();
  });
  sbActions.appendChild(resetBtn);
  sbReset();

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
      if (next === "auto") localStorage.removeItem("launcher-sandbox-theme");
      else localStorage.setItem("launcher-sandbox-theme", next);
    } catch (e) {
      /* opaque origin: the choice lasts for this visit */
    }
    paintTheme();
  });
  paintTheme();

  /*HOOK*/
})();
