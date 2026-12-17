/** Frame example copy. Not a mapping from the API or the database. See docs/DESIGN_GAPS.md. */

export const home = {
  greeting: "Evening, Joe",
  initial: "J",
  jobs: [
    { label: "Applied", value: "8", tone: "jobs" },
    { label: "Interviewing", value: "3", tone: "interview" },
    { label: "Offer", value: "1", tone: "finance" },
  ],
  nextEvent: "Globex panel · Tue 2:00 PM",
  streak: "12-day streak",
  streakNote: "Tonight's wins not logged yet",
  goals: [
    { label: "Loans", value: 62, tone: "finance" },
    { label: "Emergency", value: 41, tone: "jobs" },
    { label: "NYC move", value: 28, tone: "gold" },
  ],
};

export const finance = {
  net: "$18,472",
  cents: ".36",
  delta: "+$1,284.10 (7.5%)",
  spent: "$1,126",
  plan: "of $4,204 plan",
  used: 27,
  pace: "pace marker: day 6 of 30",
  period: "Nov 1–6",
  stats: [
    { label: "YTD income", value: "$61.2k", tone: "finance-text" },
    { label: "YTD spent", value: "$43.9k", tone: "spent-text" },
    { label: "YTD saved", value: "$9.8k", tone: "jobs-text" },
  ],
  caps: [
    { name: "Dining Out", left: "$62", rest: "left $18", cap: "$80/wk", width: 78, tone: "dining", icon: "dining", href: "/finance/spending?cat=dining-out" },
    { name: "Groceries", left: "$94", rest: "left $26", cap: "$120/wk", width: 78, tone: "groceries", icon: "groceries" },
    { name: "Transport", left: "$31", rest: "left $29", cap: "$60/wk", width: 52, tone: "transport", icon: "transport" },
    { name: "Subscriptions", left: "$48", rest: "left $7", cap: "$55/wk", width: 87, tone: "subscriptions", icon: "subscriptions" },
    { name: "Shopping", left: "$18", rest: "left $57", cap: "$75/wk", width: 24, tone: "shopping", icon: "shopping" },
    { name: "Utilities", left: "$0", rest: "left $45", cap: "$45/wk", width: 0, tone: "utilities", icon: "utilities" },
  ],
  recent: [
    { name: "Joe's Pizza", meta: "Dining Out · Today", amount: "−$14.50", positive: false, icon: "dining", tint: "bg-finance-dining/[0.12] text-finance-dining" },
    { name: "Trader Joe's", meta: "Groceries · Yesterday", amount: "−$46.12", positive: false, icon: "groceries", tint: "bg-finance-primary/[0.12] text-finance-primary" },
    { name: "Payroll (example)", meta: "Income · Nov 1", amount: "+$2,350.00", positive: true, icon: "income", tint: "bg-finance-primary/[0.12] text-finance-primary" },
  ],
  ranges: ["1W", "1M", "YTD", "1Y", "All"],
};

export const goals = [
  {
    slug: "student-loan-payoff",
    name: "Student loan payoff",
    detail: "Debt · auto-pay $400/mo",
    progress: "$12,400 / $20,000",
    note: "On track · paid off Mar 2028",
    tone: "finance",
    value: 62,
    amount: "$12,400",
    target: "/ $20,000",
    color: "#2E8B6A",
    dash: "134.4 216.8",
  },
  {
    slug: "emergency-fund",
    name: "Emergency fund",
    detail: "Savings · 3 months expenses",
    progress: "$5,170 / $12,600",
    note: "+$220 this month",
    tone: "jobs",
    value: 41,
    amount: "$5,170",
    target: "/ $12,600",
    color: "#3A86C8",
    dash: "88.9 216.8",
  },
  {
    slug: "nyc-move-fund",
    name: "NYC move fund",
    detail: "Savings · target Aug 2027",
    progress: "$2,240 / $8,000",
    note: "Behind by $310 · bump +$40/mo?",
    tone: "gold",
    value: 28,
    amount: "$2,240",
    target: "/ $8,000",
    color: "#E9B949",
    dash: "60.7 216.8",
  },
  {
    slug: "travel-japan",
    name: "Travel — Japan",
    detail: "Savings",
    progress: "$450 / $3,000",
    note: "Paused",
    tone: "subscriptions",
    value: 15,
    amount: "$450",
    target: "/ $3,000",
    color: "#8E7CC3",
    dash: "32.5 216.8",
  },
];

export const categories = ["Dining Out", "Groceries", "Transport", "Subscriptions", "Shopping", "Utilities"];

export const transactions = [
  ["Joe's Pizza", "Nov 6", "Dining Out", "-14.50"],
  ["Trader Joe's", "Nov 5", "Groceries", "-46.12"],
  ["MTA", "Nov 5", "Transport", "-2.90"],
  ["Sweetgreen", "Nov 4", "Dining Out", "-16.25"],
  ["Spotify", "Nov 3", "Subscriptions", "-11.99"],
  ["Con Ed", "Nov 2", "Utilities", "-63.40"],
  ["Payroll", "Nov 1", "Income", "+2,350.00"],
  ["Lilia", "Oct 31", "Dining Out", "-88.00"],
  ["Uber", "Oct 30", "Transport", "-18.70"],
  ["Netflix", "Oct 30", "Subscriptions", "-15.45"],
  ["Whole Foods", "Oct 29", "Groceries", "-52.30"],
  ["Amazon", "Oct 28", "Shopping", "-24.99"],
  ["Citi Bike", "Oct 27", "Transport", "-4.45"],
  ["Loan pmt", "Oct 26", "Debt", "-400.00"],
];
