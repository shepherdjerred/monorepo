import type { InvestmentReport } from "@shepherdjerred/finance/server/investments/report.ts";

const balances = [
  10_000, 10_650, 11_000, 11_900, 12_200, 12_700, 13_300, 14_100, 14_900,
  14_850, 15_600, 16_250,
];
const day = "2030-12-31";
export const fakeInvestments: InvestmentReport = {
  today: day,
  accounts: [
    {
      id: "example-retirement",
      name: "Workplace plan",
      retirement: true,
      institution: "Example Funds",
      stale: false,
      asOf: day,
      balanceAsOf: day,
      balance: 16_250,
      positions: [
        {
          ticker: "BANKX",
          name: "Balanced Index",
          shares: 125,
          price: 130,
          value: 16_250,
          basis: 15_500,
        },
      ],
      points: balances.map((value, i) => {
        const start = balances[i - 1];
        const month = "2030-" + String(i + 1).padStart(2, "0");
        const growth = start === undefined ? null : value - start - 500;
        return {
          month,
          value,
          asOf: month + "-28",
          growth,
          rate:
            start === undefined || growth === null
              ? null
              : growth / (start + 250),
          estimated: true,
          cash: { employee: 400, employer: 100, contributions: 500, other: 0 },
        };
      }),
    },
    {
      id: "example-brokerage",
      name: "Brokerage",
      retirement: false,
      institution: "Example Capital",
      stale: false,
      asOf: day,
      balanceAsOf: day,
      balance: 4250,
      positions: [
        {
          ticker: "EXPL",
          name: "Example Inc.",
          shares: 100,
          price: 42.5,
          value: 4250,
          basis: null,
        },
      ],
      points: [],
    },
  ],
};
