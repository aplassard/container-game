const $ = (s) => document.querySelector(s);
const { entries, fields, matched, pairs, films } = archive;
const money = (n) => "$" + n.toFixed(2),
  pct = (n) => (n * 100).toFixed(1) + "%",
  num = (n) => n.toLocaleString("en-US"),
  dec = (n) => n.toFixed(2);
const icons = {
  play: "M6 3v18l15-9z",
  pause: "M5 4h5v16H5zM14 4h5v16h-5z",
  prev: "M5 4v16M19 5L8 12l11 7z",
  next: "M19 4v16M5 5l11 7-11 7z",
  down: "M12 4v16M5 13l7 7 7-7",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  swap: "M3 8h18l-5-5m5 13H3l5 5",
  close: "M5 5l14 14M19 5 5 19",
  chev: "M9 5l7 7-7 7",
};
const icon = (k) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[k]}" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" fill="${["play", "prev", "next", "pause"].includes(k) ? "currentColor" : "none"}"/></svg>`;
document.querySelectorAll("[data-icon]").forEach((el) => (el.innerHTML = icon(el.dataset.icon)));
const palette = [
  "#ed602e",
  "#14867d",
  "#476aa4",
  "#d99a21",
  "#9671ad",
  "#407764",
  "#da7c40",
  "#cb6267",
  "#258aab",
  "#617c99",
  "#625a96",
  "#317165",
  "#b38444",
  "#34768a",
  "#c76343",
  "#788f55",
  "#82655a",
  "#738393",
];
const profiles = [
  [
    "The harbor merchant",
    "A network trained through self-play estimates each seat’s chances of winning. A short search guides the next move. This player makes its biggest sales when rivals pay a premium at its harbor.",
  ],
  [
    "The manufacturer",
    "A self-play network evaluates moves within a turn. It represents colors relative to its scoring card. In play it expands production, trades stock for Bank cash and often triggers the end.",
  ],
  [
    "The cargo carrier",
    "A small value network works with a local rules simulator and a search over actions. It tracks opponents’ money and tends to sail with large loads.",
  ],
  [
    "The auction analyst",
    "A handwritten policy keeps a ledger of sales, bids and cash transfers. It checks how adding up to two containers might change its island score after the mandatory discard.",
  ],
  [
    "The bid reader",
    "This player estimates rivals’ cards and willingness to pay from revealed bids. As supply falls, it puts less weight on future opportunities to improve its island collection.",
  ],
  [
    "The two-move planner",
    "A self-play network evaluates pairs of actions. Public transactions help it track each rival’s balance and estimate which secret scoring card they hold.",
  ],
  [
    "The market watcher",
    "This policy prices stock using rivals’ purchases and estimates delivery revenue from past sales. It averages over possible opposing cards to inform close decisions.",
  ],
  [
    "The position evaluator",
    "A handwritten model estimates the result of each candidate move. A small neural network evaluates promising positions after a quick first pass.",
  ],
  [
    "The card detective",
    "A probabilistic model compares bids with what the cargo would be worth under 24 possible card assignments. It combines those estimates with available credit to price deliveries.",
  ],
  [
    "The adaptive trader",
    "It ranks legal actions after each move. It usually expands both production and storage, then adjusts prices in response to purchases and competing inventory.",
  ],
  [
    "The hybrid planner",
    "A handwritten scoring function and neural network evaluate positions together. The player looks two moves ahead and uses the network to rerank its leading candidates.",
  ],
  [
    "The ledger keeper",
    "Every revealed bid updates weights across 24 possible assignments of the other scoring cards. The algorithm estimates how much of the cargo’s value each rival will pay.",
  ],
  [
    "The collection builder",
    "Its rules account for the mandatory island discard and the bonus for collecting all five colors. It values each load by the change it makes to the collection.",
  ],
  [
    "The cautious bidder",
    "A heuristic player estimates incremental island value. It weighs the double payment from accepting a bid against the benefits of keeping the goods and repays loans when possible.",
  ],
  [
    "The volume trader",
    "It lists goods at the lowest factory price, buys inexpensive inventory for resale and aims to fill its ship quickly. Its own scoring card guides the bids.",
  ],
  [
    "The reserve keeper",
    "A deterministic policy keeps cash in reserve, builds a second factory early and looks for opportunities to exchange inventory for Bank cash.",
  ],
  [
    "The conservative trader",
    "Its rules weigh island value after discards, favor conservative bids and compare the cost of keeping a load with the subsidy from selling it.",
  ],
  [
    "The low-price shipper",
    "A low-price factory market feeds a cycle of purchases and deliveries. Cargo selection accounts for both immediate island points and projected collection value.",
  ],
];
const name = (i) => entries[i].name + " " + entries[i].effort;
const short = (i) => entries[i].name.split(" ")[0] + " " + entries[i].effort;
const box = (i) => `<i class="container" style="--paint:${palette[i]}"></i>`;
const time = (n) => (n >= 3600 ? (n / 3600).toFixed(1) + " h" : (n / 60).toFixed(1) + " min");
function press(group, el) {
  $(group)
    .querySelectorAll("button")
    .forEach((b) => b.setAttribute("aria-pressed", b === el));
}
let n = 18,
  expanded = false,
  sort = "win",
  desc = true;
const columns = {
  name: "Player",
  effort: "Effort",
  win: "Win rate",
  place: "Avg. finish",
  score: "Avg. score",
  rating: "Rating",
};
$("#sortMobile").innerHTML = Object.entries(columns)
  .flatMap(([k, v]) =>
    ["desc", "asc"].map(
      (d) =>
        '<option value="' + k + "-" + d + '">' + v + (d === "desc" ? " ↓" : " ↑") + "</option>",
    ),
  )
  .join("");
$("#sortMobile").onchange = (e) => {
  const [k, d] = e.target.value.split("-");
  sort = k;
  desc = d === "desc";
  board();
};
function board() {
  $("#sortMobile").value = sort + "-" + (desc ? "desc" : "asc");
  const rows = fields[n]
    .slice()
    .sort((a, b) => b.win - a.win)
    .map((r, k) => ({ ...r, ...entries[r.id], rank: k + 1 }));
  const val = (r) => (sort === "effort" ? ["Low", "Medium", "High"].indexOf(r.effort) : r[sort]);
  rows.sort(
    (a, b) =>
      (desc ? -1 : 1) *
      (typeof val(a) === "string" ? val(a).localeCompare(val(b)) : val(a) - val(b)),
  );
  $("#sample").textContent =
    num((rows[0].count * n) / 4) +
    " games  ·  " +
    num(rows[0].count) +
    " per player  ·  " +
    (n === 18 ? "Full field" : "Only games between the top " + n);
  $("#columns").innerHTML =
    "<tr><th>#</th>" +
    Object.entries(columns)
      .map(
        ([key, label]) =>
          `<th aria-sort="${key === sort ? (desc ? "descending" : "ascending") : "none"}"><button data-sort="${key}">${label} ${key === sort ? (desc ? "↓" : "↑") : ""}</button></th>`,
      )
      .join("") +
    "<th></th></tr>";
  $("#ranking").innerHTML = rows
    .slice(0, expanded ? n : 6)
    .map(
      (r) =>
        `<tr data-id="${r.id}"><td>${String(r.rank).padStart(2, "0")}</td><td><button aria-label="View ${name(r.id)}">${box(r.id)}${r.name}</button></td><td><span class="badge ${r.effort}">${r.effort}</span></td><td><div class="win"><b>${(r.win * 100).toFixed(2)}%</b><i><em style="background:${palette[r.id]};width:${r.win * 100}%"></em></i></div></td><td>${dec(r.place)}</td><td>${r.score.toFixed(1)}</td><td>${Math.round(r.rating)}</td><td>${icon("chev")}</td></tr>`,
    )
    .join("");
  $("#expand").innerHTML = expanded ? "Show fewer ↑" : "Show all " + n + " players ↓";
}
$("#field").onclick = (e) => {
  if (!e.target.dataset.n) return;
  n = +e.target.dataset.n;
  expanded = false;
  press("#field", e.target);
  sort = "win";
  desc = true;
  board();
};
$("#columns").onclick = (e) => {
  const k = e.target.dataset.sort;
  if (!k) return;
  desc = sort === k ? !desc : ["win", "rating", "score"].includes(k);
  sort = k;
  board();
  $('#columns [data-sort="' + k + '"]').focus({ preventScroll: true });
};
$("#expand").onclick = () => {
  expanded = !expanded;
  board();
  if (!expanded) $("#results").scrollIntoView();
};
$("#ranking").onclick = (e) => {
  const i = +e.target.closest("tr").dataset.id,
    a = entries[i],
    r = fields[n][i];
  $("#bio").innerHTML =
    `<div class="eyebrow">${n === 18 ? "All 18" : "Top " + n} · Player profile</div><h2 id="detailTitle">${name(i)}</h2><h3>${profiles[i][0]}</h3><p>${profiles[i][1]}</p><dl>${Object.entries(
      {
        "Outright wins": r.outright,
        "Shared wins": r.shared,
        "Average score": dec(r.score),
        Rating: Math.round(r.rating),
        "Average finish": dec(r.place),
        "Win rate": pct(r.win),
        "Development time": time(a.seconds),
        "Recorded practice games": a.practiceGames,
        Revisions: a.revisions,
        "Median decision": dec(a.medianUs / 1000) + " ms",
        "95th percentile": dec(a.p95Us / 1000) + " ms",
      },
    )
      .map(([k, v]) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>")
      .join(
        "",
      )}</dl><h4>Full field · Win rate by seat</h4><div class="seats">${a.seats.map((v, k) => "<div>Seat " + (k + 1) + "<b>" + pct(v) + "</b></div>").join("")}</div><p class="foot">Full-field 95% interval for win rate &nbsp; ${a.creditCI.map(pct).join(" – ")}</p><button class="button" id="inspect">Compare strategies ${icon("arrow")}</button>`;
  $("#inspect").onclick = () => {
    $("#detail").close();
    left = i;
    right = i === 0 ? 1 : 0;
    compare();
    location.hash = "compare";
    $("#compare").scrollIntoView();
  };
  $("#detail").showModal();
};
$("#detail").onclick = (e) => {
  if (
    e.target === $("#detail") &&
    !(
      e.clientX > $("#detail").getBoundingClientRect().left &&
      e.clientX < $("#detail").getBoundingClientRect().right &&
      e.clientY > $("#detail").getBoundingClientRect().top &&
      e.clientY < $("#detail").getBoundingClientRect().bottom
    )
  )
    $("#detail").close();
};
function story(w) {
  const d = matched.map((a) => a[w]);
  $("#storyText").innerHTML =
    "<p>" +
    [
      "Against the same 84 trios of stronger opponents, Low averaged 65.7 points to Medium’s 69.6. But the best rival at Low’s tables averaged just 64.6, compared with 71.5 at Medium’s tables.",
      "With one bottom-six player, Medium earns about $11 more at the harbor than it did against stronger trios. Low still leads in wins.",
      "Each bottom-six rival spends $24.86 at Medium’s harbor on average. The stronger rival at those same tables spends just $2.98. Medium takes the lead.",
      "With all three rivals from the bottom six, Medium earns over $80 per game at its harbor. That is more than triple its revenue against the strongest trios. This is the smallest sample.",
    ][w] +
    "</p>";
  $("#storyGraph").innerHTML =
    "<div><small>Player</small><small>Win rate</small><small>Harbor sales</small></div>" +
    [1, 0, 2]
      .map(
        (i) =>
          `<div><b>${short(i)}</b><span>${pct(d[i].win)}<i style="width:${100 * d[i].win}%;background:${palette[i]}"></i></span><span>${money(d[i].hr)}</span></div>`,
      )
      .join("") +
    '<p class="foot">' +
    d[0].count +
    " games per entry · Same opponent trios, different deals. One Opus per table.</p>";
}
$("#weak").onclick = (e) => {
  if (!e.target.dataset.w) return;
  press("#weak", e.target);
  story(+e.target.dataset.w);
};
let left = 1,
  right = 0,
  mode = "economy";
for (const key of ["left", "right"]) {
  $("#" + key).innerHTML = entries
    .map((_, i) => '<option value="' + i + '">' + name(i) + "</option>")
    .join("");
  $("#" + key).onchange = (e) => {
    const i = +e.target.value;
    if (i === (key === "left" ? right : left)) [left, right] = [right, left];
    else if (key === "left") left = i;
    else right = i;
    compare();
  };
}
$("#swap").onclick = () => {
  [left, right] = [right, left];
  compare();
};
$("#metrics").onclick = (e) => {
  if (!e.target.dataset.key) return;
  mode = e.target.dataset.key;
  press("#metrics", e.target);
  compare();
};
function compare() {
  $("#left").value = left;
  $("#right").value = right;
  $("#profiles").innerHTML = [left, right]
    .map((i) => `<article><h3>${profiles[i][0]}</h3><p>${profiles[i][1]}</p></article>`)
    .join("");
  const p = pairs.find((p) => [left, right].includes(p.a) && [left, right].includes(p.b)),
    a = p.a === left ? p.points : 1 - p.points;
  $("#pair").innerHTML =
    `<div><b>${pct(a)}</b><span>Head-to-head · ${p.games} games</span><b>${pct(1 - a)}</b></div><div class="split"><i style="width:${a * 100}%"></i></div><p class="foot">Higher finish earns one point. Ties split it. Holm-adjusted p ${p.adjusted < 0.001 ? "&lt; 0.001" : "= " + p.adjusted.toFixed(3)}.</p>`;
  const eco = mode === "economy";
  $(".compact h3").textContent = eco ? "Average per game" : "Development and runtime";
  const metrics = eco
    ? [
        ["made", "Containers produced"],
        ["fac", "Factories added"],
        ["wh", "Warehouses added"],
        ["bank", "Bank cash won", money],
        ["trade", "Paid to rival markets", money],
        ["hr", "Harbor sales", money],
        ["cargo", "Containers shipped"],
        ["auction", "Delivery proceeds", money],
        ["trigger", "Triggered game end", pct],
        ["score", "Final score"],
      ]
    : [
        ["seconds", "Build duration", time],
        ["practiceGames", "Practice games", num],
        ["revisions", "Revisions", num],
        ["medianUs", "Median decision", (v) => dec(v / 1000) + " ms"],
        ["p95Us", "95th percentile", (v) => dec(v / 1000) + " ms"],
      ];
  $("#bars").innerHTML = metrics
    .map(([k, label, fmt = dec]) => {
      const [a, b] = [left, right].map((i) => (eco ? fields[18][i] : entries[i])[k]),
        max = Math.max(a, b, 0.00001);
      return `<div><b>${fmt(a)}</b><i><em style="width:${(a / max) * 100}%"></em></i><span>${label}</span><i><em style="width:${(b / max) * 100}%"></em></i><b>${fmt(b)}</b></div>`;
    })
    .join("");
  $("#metricNote").textContent = eco
    ? "Full field, completed games only. Bars scale separately for each row. Sales are gross receipts. Delivery proceeds include subsidies."
    : "Final build attempt, including local experiments. Practice counts cover organizer tools only. Decision times use the full field.";
}
board();
story(0);
compare();

const stories = {
 8431:["A win without island points",35,[
 [0,"Opening","Only four shipments will reach the island in this game. Watch Sonnet Low turn its own production into Bank cash."],
 [27,"First cash lot","Sonnet Low trades five containers for $6. It has no island points and is two points behind Sol."],
 [35,"Seven for nine","Opus Low has just offered six containers for $9. Sonnet Low produces three and raises the bid to seven."],
 [39,"A narrow lead","Sonnet Low collects $9 from the Bank and ends the turn ahead by one."],
 [43,"No island points","Sonnet Low triggers the end. Its $24 in cash and one $2 harbor container beat both rivals on 24 points."]]],
 10164:["The 287-point outlier",236,[
 [0,"Opening","This 253-turn game features three Sonnet entries and Sol. The winner scores more than ten times as much as the winner of game 8431."],
 [150,"Two stranded rivals","Sonnet Low and High both show −22. Sol has committed $28 to a Bank lot of 12 containers."],
 [200,"Nine apart","Sonnet Medium leads Sol by nine. Their fortunes are about to diverge."],
 [237,"A dollar for five","Sol bids just $1 for the full load. Sonnet Medium pays that dollar to keep it, adding 22 island points."],
 [252,"Ten for a dollar","The Bank hands Sonnet Medium ten containers for $1. At $3 apiece in the holding area, they add 30 points."],
 [253,"No competing bid","Every rival bids zero. Sonnet Medium keeps all five containers for free and finishes with $143 cash, 52 island points and 92 points from other holdings."]]],

  6434: [
    "The Bank turnaround",
    68,
    [
      [
        0,
        "Opening",
        "Opus Low needs buyers for its factory goods. The Bank provides another source of income.",
      ],
      [
        65,
        "The buyout",
        "Low keeps its own one-container delivery for $3. The extra color raises its island value by ten points.",
      ],
      [
        68,
        "Four behind",
        "Low can end the game on its next turn, but it trails Sonnet High by four. Watch what it does with its factory stock.",
      ],
      [
        69,
        "The bid",
        "Low offers three containers for $12. It needs the bid to stand until its next turn. The goods are temporarily off the board.",
      ],
      [
        73,
        "Cash out",
        "The Bank pays Low $12. A final production costs $1 and ends the game. Low wins by five.",
      ],
    ],
  ],
  9335: [
    "The $26 runoff",
    54,
    [
      [
        0,
        "Opening",
        "All three Opus players share a table. High ships large loads while Low builds its island.",
      ],
      [
        54,
        "A first tie",
        "A three-way bidding tie goes to a runoff. Watch the smaller margins that decide these auctions.",
      ],
      [
        57,
        "Five containers",
        "Low raises its $22 bid to $26 and beats Medium by $2. The cargo adds 42 island points for Low. High collects $52 including the subsidy.",
      ],
      [
        58,
        "One point",
        "Low pays High a $1 production wage. Low’s $17 in cash and 70 island points help it edge High, who has $79 in cash.",
      ],
    ],
  ],
  7036: [
    "The $182 harbor",
    12,
    [
      [0, "Opening", "Watch who shops at Opus Medium’s harbor. Two rivals keep coming back."],
      [
        13,
        "Repeat buyers",
        "Terra pays $12 for two containers. The same price shows up repeatedly as Medium’s stock turns over.",
      ],
      [
        28,
        "Another $12",
        "Sol has made a second $12 purchase in five turns. Selling at the harbor gives Medium cash to bid at delivery auctions.",
      ],
      [
        84,
        "Last customer",
        "One last $18 sale brings Medium’s gross harbor receipts to $182. Its island is worth another 112 points.",
      ],
    ],
  ],
  11014: [
    "One point ahead",
    66,
    [
      [
        0,
        "Opening",
        "Two Astra and two Opus players share the table. Three of them will finish on exactly the same score.",
      ],
      [
        66,
        "Final stretch",
        "Follow Astra High in the closing turns. The last two transactions will change the order.",
      ],
      [
        69,
        "A $12 bid",
        "Astra High beats Low’s bid by a dollar. Medium collects $24 and is within a point of the leaders.",
      ],
      [
        70,
        "Photo finish",
        "Astra High exchanges four containers for $13 and triggers the end. Its production wage brings Medium up to 56, alongside both other rivals. Astra High wins with 57.",
      ],
    ],
  ],
};
const order = [6434, 9335, 7036, 11014, 8431, 10164],
  inks = ["#ff9668", "#62d8c4", "#fbce67", "#afb7ff"];
let film, turn, game, timer;
const who = (i) =>
  film.seats[i] === 14 ? "Sol 5.6 Low" : film.seats[i] === 9 ? "Sol 6.2 Low" : short(film.seats[i]);
const tag = (i) => '<b style="color:' + inks[i] + '">' + who(i) + "</b>";
let fleet = false;
function fleetView(f) {
  const lanes = ["Harbors", "Bank", "Ocean", "Island"];
  const docks = [85, 225, 371, 508];
  return `<svg viewBox="0 0 590 177" role="img" aria-label="Locations of ships at the end of the turn">
 <rect x="0" y="21" width="590" height="132" rx="6" fill="#133648"/>
 ${lanes.map((s, i) => `<text x="${docks[i]}" y="14" text-anchor="middle">${s}</text><path d="M${docks[i] - 69} 22v131" stroke="#ffffff18"/>`).join("")}
 ${f.board
   .map((p, i) => {
     const y = 39 + i * 32;
     const x =
       docks[typeof p.location === "object" ? 0 : { bank: 1, ocean: 2, island: 3 }[p.location]];
     const colors = p.cargo.flatMap((n, c) => Array(n).fill(film.colors[c]));
     return `<path d="M12 ${y + 10}h565" stroke="#519ca8" opacity=".4" stroke-dasharray="7 5 36 11 50 4"/>
 <g class="vessel" data-ship="${i}" style="transform:translate(${x}px,${y}px)">
 <path d="M-37 -2H36L27 8H-32Z" fill="${inks[i]}"/><path fill="#fff0cd" d="M-30 -3v-11h10v11zM-27 -14v-4h3v4Z"/><path stroke="#113042" d="M-29 -11h8"/>
 ${colors.map((c, k) => `<rect x="${-17 + 10 * k}" y="-12" width="9" height="9" fill="var(--${c})"/>`).join("")}
 </g>`;
   })
   .join("")}
 <text x="8" y="172">Bank lots · ${f.bank.map((v) => "$" + v).join(" / ")}</text>
 <text x="342" y="172">Supply</text>
 ${film.colors.map((c, i) => `<rect x="${393 + i * 40}" y="162" width="10" height="10" fill="var(--${c})"/><text x="${406 + i * 40}" y="172">${f.supply[i]}</text>`).join("")}
 </svg>`;
}
$("#views").onclick = (e) => {
  if (e.target.tagName !== "BUTTON") return;
  fleet = e.target.dataset.view === "fleet";
  press("#views", e.target);
  paint();
};

function paint() {
  const f = film.frames[turn],
    last = film.frames.length - 1;
  $("#count").textContent =
    turn === last ? "Final · " + turn + " turns" : "Turn " + turn + " / " + last;
  $("#seek").value = turn;
  $("#prev").disabled = !turn;
  $("#next").disabled = turn === last;
  const scores = film.frames.flatMap((f) => f.board.map((p) => p.score));
  const lo = Math.min(0, ...scores),
    hi = Math.ceil(Math.max(...scores) / 10) * 10,
    x = (i) => 35 + (540 * i) / last,
    y = (v) => 145 - (130 * (v - lo)) / (hi - lo);
  const oldPositions = Array.from(
    document.querySelectorAll(".vessel"),
    (v) => getComputedStyle(v).transform,
  );
  $("#chart").innerHTML = fleet
    ? fleetView(f)
    : '<svg viewBox="0 0 590 166" role="img" aria-label="Score history through turn ' +
      turn +
      '">' +
      [lo, Math.round((lo + hi) / 2), hi]
        .map(
          (v) =>
            `<path d="M35 ${y(v)}h540" stroke="#ffffff27"/><text x="0" y="${y(v) + 4}">${v}</text>`,
        )
        .join("") +
      `<path d="M${x(turn)} 8v145" stroke="#ffffff80" stroke-dasharray="4 4"/>` +
      f.board
        .map(
          (p, i) =>
            `<polyline stroke="${inks[i]}" fill="none" stroke-width="2.5" stroke-linejoin="round" points="${film.frames
              .slice(0, turn + 1)
              .map((v, k) => x(k) + "," + y(v.board[i].score))
              .join(" ")}"/><circle cx="${x(turn)}" cy="${y(p.score)}" r="4" fill="${inks[i]}"/>`,
        )
        .join("") +
      "</svg>";
  if (fleet && !matchMedia("(prefers-reduced-motion: reduce)").matches)
    document.querySelectorAll(".vessel").forEach((v, i) => {
      if (oldPositions[i])
        v.animate([{ transform: oldPositions[i] }, { transform: v.style.transform }], {
          duration: 340,
          easing: "ease-out",
        });
    });
  $("#events").scrollTop = 0;
  $("#players").innerHTML =
    "<div><small>Player</small><small>Ship</small><small>Cash</small><small>Island</small><small>Other*</small><small>Score</small></div>" +
    f.board
      .map(
        (p, i) =>
          `<div class="${turn === last ? (p.score === Math.max(...f.board.map((v) => v.score)) ? "active" : "") : i === f.active ? "active" : ""}">${tag(i)}<span>${p.cargo.map((v, k) => ('<i style="background:var(--' + film.colors[k] + ')" title="' + film.colors[k] + '"></i>').repeat(v)).join("") || "–"}</span><span>$${p.cash}</span><span>${p.island}</span><span>${p.rest}</span><strong>${p.score}</strong></div>`,
      )
      .join("") +
    "<small>* Leftovers minus loan penalties</small>";
  const note = stories[game][2].filter((a) => a[0] <= turn).at(-1);
  $("#events").innerHTML =
    `<div class="caption">Turn ${turn} · ${turn === last ? "Final scoring" : turn ? who(f.active) : "Starting positions"}</div>` +
    (f.events
      .map(([i, t]) => "<p>" + tag(i) + " " + t.replace(/@(\d)/g, (_, k) => tag(+k)) + "</p>")
      .join("") ||
      (turn
        ? "<p>No material change this turn.</p>"
        : "<p>Four players start with one factory and one warehouse apiece.</p>")) +
    `<div class="comment"><strong>Turn ${note[0]} · ${note[1]}</strong><p>${note[2]}</p></div>`;
  $("#moments")
    .querySelectorAll("button")
    .forEach((b) => b.setAttribute("aria-pressed", +b.dataset.t === note[0]));
  if (turn === last) pause();
}
function pause() {
  clearInterval(timer);
  timer = null;
  $("#play").innerHTML = icon("play");
  $("#play").setAttribute("aria-label", "Play");
}
function start() {
  if (turn === film.frames.length - 1) {
    turn = 0;
    paint();
  }
  $("#play").innerHTML = icon("pause");
  $("#play").setAttribute("aria-label", "Pause");
  timer = setInterval(
    () => {
      turn++;
      paint();
    },
    1750 / Number($("#speed").value),
  );
}
function choose(id) {
  pause();
  game = id;
  film = films[id];
  const [title, t, notes] = stories[id];
  turn = t;
  $("#seek").max = film.frames.length - 1;
  $("#filmTitle").textContent = title;
  $("#playlist").innerHTML = order
    .map(
      (k) =>
        `<button data-film="${k}" aria-pressed="${k === id}"><small>Game ${k}</small>${stories[k][0]}</button>`,
    )
    .join("");
  $("#moments").innerHTML =
    "<small>Jump to</small>" +
    notes.map(([t, label]) => `<button data-t="${t}">${label}</button>`).join("");
  paint();
}
$("#playlist").onclick = (e) => {
  const b = e.target.closest("button");
  if (b) {
    choose(+b.dataset.film);
    $(".screen").scrollIntoView({ block: innerWidth < 940 ? "start" : "center" });
  }
};
$("#moments").onclick = (e) => {
  if (e.target.dataset.t) {
    pause();
    turn = +e.target.dataset.t;
    paint();
  }
};
$("#play").onclick = () => (timer ? pause() : start());
$("#prev").onclick = () => {
  pause();
  turn--;
  paint();
};
$("#next").onclick = () => {
  pause();
  turn++;
  paint();
};
$("#seek").oninput = (e) => {
  pause();
  turn = +e.target.value;
  paint();
};
$("#speed").onchange = () => {
  if (timer) {
    pause();
    start();
  }
};
$("#watch").onclick = (e) => {
  e.preventDefault();
  choose(6434);
  location.hash = "replays";
  $(".screen").scrollIntoView({ block: innerWidth < 940 ? "start" : "center" });
  start();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pause();
});
const replayParams = new URLSearchParams(location.search);
const requestedGame = Number(replayParams.get("game"));
if (order.includes(requestedGame)) {
  choose(requestedGame);
  const requestedTurn = Number(replayParams.get("turn"));
  if (replayParams.has("turn") && Number.isInteger(requestedTurn) && requestedTurn >= 0 && requestedTurn < film.frames.length) {
    turn = requestedTurn;
    paint();
  }
} else choose(6434);

// The table explorer has its own filter so it can open on strong games
// while leaving the official leaderboard on the full standings.
let tableLimit = 12,
  loadSize = 0;
const fixed = (v) => Number(v.toFixed(1)).toString();
const band = (v) => fixed(v.p10) + "–" + fixed(v.p90);
function renderScore() {
  const group = archive.tables[tableLimit].bins.find((b) => b.start === Number($("#guess").value));
  const range = group.start + "–" + (group.start + 4);
  $("#guessLabel").textContent = range;
  $("#guess").setAttribute("aria-valuetext", range + " points");
  $("#guessResult").innerHTML = group.count
    ? `Players in this band earned <b>${pct(group.wins / group.count)} win credit</b> across ${num(group.count)} finishes. Shared wins count fractionally.`
    : "No finishes in this band.";
}
function renderReceipt() {
  const table = archive.tables[tableLimit];
  const d = loadSize ? table.bySize[loadSize - 1] : table.all;
  const dollar = (v) => (v === null ? "—" : money(v));
  $("#receipt").innerHTML =
    `<strong>${loadSize ? loadSize + " container" + (loadSize > 1 ? "s" : "") : "All shipments"}</strong><span>${num(d.count)} auctions</span>
 <span>Sold to a rival · ${num(d.sold)}</span><b>${dollar(d.salePrice)} / unit</b>
 <span>Kept by seller · ${num(d.kept)}</span><b>${dollar(d.buyoutPrice)} / unit</b>
 <span>Went to a runoff</span><b>${pct(d.runoffs / d.count)}</b>`;
}
function renderTables() {
  const t = archive.tables[tableLimit],
    a = t.all;
  const label =
    tableLimit === 18 ? "All entries eligible" : "All four players in the top " + tableLimit;
  $("#tableSample").textContent =
    label + " · " + num(t.count) + " completed games · " + num(a.count) + " delivery auctions";
  const metrics = [
    [
      "Turns per game",
      t.meanTurns.toFixed(1),
      (t.meanTurns / 4).toFixed(1) + " per player on average",
    ],
    [
      "Deliveries per game",
      (a.count / t.count).toFixed(1),
      (a.units / a.count).toFixed(2) + " containers per shipload",
    ],
    ["Seller buyouts", pct(a.kept / a.count), num(a.kept) + " of " + num(a.count) + " auctions"],
    ["Island price", money(a.salePrice), "per container bought from a rival"],
  ];
  $("#pulse").innerHTML = metrics
    .map(
      ([label, value, detail]) =>
        `<div><small>${label}</small><strong>${value}</strong><span>${detail}</span></div>`,
    )
    .join("");
  const single = t.bySize[0],
    full = t.bySize[4];
  $("#cargoLead").innerHTML =
    `Sellers kept <b>${pct(single.kept / single.count)}</b> of single containers and <b>${pct(full.kept / full.count)}</b> of full loads. Select a shipment size to see prices and runoffs.`;
  const max = Math.max(...t.bySize.map((d) => d.kept / d.count));
  $("#loads").innerHTML =
    "<div><small>Load</small><small>Kept by seller</small><small>Rate</small></div>" +
    [a, ...t.bySize]
      .map(
        (d, k) =>
          `<button data-size="${k}" aria-pressed="${loadSize === k}" aria-label="${k ? k + " container" + (k > 1 ? "s" : "") : "All shipments"}, ${pct(d.kept / d.count)} kept"><span>${k ? '<i aria-hidden="true"></i>'.repeat(k) : "All"}</span><span><em style="width:${(100 * d.kept) / d.count / max}%"></em></span><b>${pct(d.kept / d.count)}</b></button>`,
      )
      .join("");
  renderReceipt();
  $("#finishLead").innerHTML =
    `The median win margin was <b>${fixed(t.gap.median)} points</b>. In ${pct(t.close / t.count)} of games the top two finished within five points, including ties.`;
  const axisMin = Math.floor(Math.min(...t.scores.map((d) => d.p10)) / 10) * 10,
    axisMax = Math.ceil(t.scores[0].p90 / 10) * 10;
  const x = (v) => (100 * (v - axisMin)) / (axisMax - axisMin);
  $("#places").innerHTML =
    "<div><small>Place</small><small>Middle 80%</small><small>Median</small></div>" +
    t.scores
      .map(
        (d, k) =>
          `<div><b>${["1st", "2nd", "3rd", "4th"][k]}</b><span><em style="left:${x(d.p10)}%;width:${x(d.p90) - x(d.p10)}%"></em><i style="left:${x(d.median)}%"></i><span>${band(d)} pts</span></span><strong>${fixed(d.median)}</strong></div>`,
      )
      .join("");
  renderScore();
  $("#tradeoff").innerHTML =
    `<strong>${pct(a.covers / a.kept)}</strong><p>of buyouts added more island points immediately than the seller gave up in cash by keeping the shipment. Later deliveries can change that value.</p>`;
  const rows = [
    [
      "Game length",
      [
        ["Median turns", fixed(t.turns.median)],
        ["Middle 80% of games", band(t.turns) + " turns"],
        ["Shortest to longest", t.turns.min + "–" + t.turns.max + " turns"],
        ["Games with a loan", pct(t.loan / t.count)],
        ["Games with a default", pct(t.defaults / t.count)],
      ],
    ],
    [
      "Market prices per container",
      [
        ["Factory purchases", money(t.factory)],
        ["Harbor purchases", money(t.harbor)],
        ["Bank cash received", money(t.bank)],
        ["Island, including buyouts", money(a.pooledPrice)],
        ["Seller receipts with subsidy¹", money(a.salePrice * 2)],
      ],
    ],
    [
      "Island deliveries",
      [
        ["Sales to rivals", num(a.sold)],
        ["Containers sold to rivals", num(a.saleUnits)],
        ["Bids paid to sellers", "$" + num(a.paid)],
        ["Games without a buyout", pct(t.missing / t.count)],
        ["Discarded at scoring per game", t.discarded.toFixed(1)],
      ],
    ],
    [
      "The finish",
      [
        ["All players’ score range", t.scores[3].min + " to " + t.scores[0].max],
        ["Winning score range", t.scores[0].min + " to " + t.scores[0].max],
        ["Winner scored at least 100", pct(t.over100 / t.count)],
        ["Tied on points for first", pct(t.ties / t.count)],
        ["Win credit to cash leaders²", pct(t.cash)],
      ],
    ],
  ];
  $("#ledger").innerHTML =
    rows
      .map(
        ([head, items]) =>
          `<article><h4>${head}</h4>${items.map(([key, val]) => `<div><span>${key}</span><b>${val}</b></div>`).join("")}</article>`,
      )
      .join("") +
    '<p class="foot">¹ Sales to rivals only. The subsidy matches the accepted bid. &nbsp; ² The share of all win credit earned by players holding the most cash at their table, including cash ties.</p>';
}
$("#tableField").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  tableLimit = Number(b.dataset.limit);
  press("#tableField", b);
  renderTables();
};
$("#loads").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  loadSize = Number(b.dataset.size);
  press("#loads", b);
  renderReceipt();
};
$("#guess").oninput = renderScore;
for (const b of document.querySelectorAll("[data-replay]"))
  b.onclick = () => {
    choose(Number(b.dataset.replay));
    turn = Number(b.dataset.turn);
    paint();
    $(".screen").scrollIntoView({ block: innerWidth < 940 ? "start" : "center" });
    $("#play").focus({ preventScroll: true });
  };
renderTables();
