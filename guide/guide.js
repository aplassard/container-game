const el = (id) => document.getElementById(id);
const slider = el("bid");
let buying = true;
function display() {
  const bid = Number(slider.value);
  // The same ship leaves the seller under either outcome of a buyout decision.
  const first = buying ? 42 - bid : 10 - bid;
  const second = buying ? 2 * bid - 15 : 2 * bid;
  const gap = first - second;
  const points = Math.abs(gap) + " point" + (Math.abs(gap) === 1 ? "" : "s");
  const signed = (v) => (v > 0 ? "+" + v : String(v).replace("-", "−"));
  el("price").textContent = "$" + bid;
  el("a").textContent = signed(first);
  el("b").textContent = signed(second);
  el("effect").textContent = buying
    ? gap === 0
      ? "Both scores change by the same amount."
      : "Your lead over the seller " + (gap > 0 ? "grows" : "shrinks") + " by " + points + "."
    : gap === 0
      ? "Keeping and selling are worth the same."
      : (gap > 0 ? "Keeping" : "Selling") + " is worth " + points + " more to you.";
}
function scenario(isBuyer) {
  buying = isBuyer;
  el("buyer").setAttribute("aria-pressed", String(buying));
  el("seller").setAttribute("aria-pressed", String(!buying));
  el("context").textContent = buying
    ? "Five containers add 42 island points. The seller gives up 15 points of cargo and receives twice your bid."
    : "One container adds 10 island points. You can pay the high bid to keep it or sell for twice the bid.";
  el("first").textContent = buying ? "Your change" : "Keep · 10 − bid";
  el("second").textContent = buying ? "Seller’s change" : "Sell · 2 × bid";
  el("bidName").textContent = buying ? "Your bid" : "Highest rival bid";
  el("assume").textContent = buying
    ? "Assumes your bid wins and the seller accepts. In the actual runoff the next bid was $24. This compares the exchange alone, before loans or later actions."
    : "Both choices unload the same ship, so its three cargo points cancel in the comparison. A rival’s gain and future deliveries can change your decision.";
  slider.max = buying ? 45 : 12;
  slider.value = buying ? 26 : 3;
  display();
}
el("buyer").onclick = () => scenario(true);
el("seller").onclick = () => scenario(false);
el("reset").onclick = () => scenario(buying);
slider.oninput = display;
scenario(true);
