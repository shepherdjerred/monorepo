import type {
  AccountBenefits,
  BenefitPeriod,
  Decision,
  Overview,
  Setting,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { TODAY } from "./fake-accounts.ts";

const april: BenefitPeriod = {
  start: "2030-04-01",
  end: "2030-04-30",
  cap: 2500,
  received: 0,
  used: 0,
  pending: 1250,
  remaining: 2500,
  status: "Needs verification",
};
const march: BenefitPeriod = {
  start: "2030-03-01",
  end: "2030-03-31",
  cap: 2500,
  received: 2500,
  used: 2500,
  pending: 0,
  remaining: 0,
  status: "Reimbursed",
};

export function createFakeBenefits() {
  let item: AccountBenefits = {
    account: {
      id: "card",
      name: "Example Card",
      institution: "Example Bank",
      type: "credit_card",
      stale: false,
      closed: false,
    },
    productId: "example",
    name: "Example Rewards",
    url: null,
    price: 6000,
    billing: "year",
    anniversary: "2029-05-08",
    renewal: "2030-05-08",
    fees: 0,
    credits: 2500,
    rewards: 400,
    interest: 0,
    start: "2030-01-01",
    end: "2030-12-31",
    incomplete: true,
    settings: {},
    decisions: [],
    charges: [],
    perks: [
      {
        ...april,
        id: "books",
        name: "Book credit",
        cadence: "month",
        terms: "Buy from a participating bookstore.",
        enrollment: true,
        periods: [march, april],
        received: 2500,
        evidence: [
          {
            id: "books",
            date: "2030-04-17",
            label: "Example Books",
            amount: -1250,
            reason: "Bookstore purchase. Check enrollment.",
            role: "purchase",
            expected: 1250,
            status: "Needs verification",
          },
        ],
      },
      {
        ...march,
        id: "lounge",
        name: "Lounge access",
        cadence: "year",
        terms: "Show your pass at the desk.",
        kind: "manual",
        periods: [],
        end: "2030-12-31",
        cap: null,
        received: 0,
        used: 0,
        status: "Available",
        remaining: null,
        evidence: [],
      },
    ],
  };
  return {
    "benefits.overview": (): Overview => ({
      today: TODAY,
      year: 2030,
      firstYear: 2028,
      accounts: [item],
      products: [{ id: "example", name: "Example Rewards" }],
    }),
    "benefits.save": ({ settings }: { settings: Setting }) => {
      item = { ...item, settings };
    },
    "benefits.decide": ({ decision }: { decision: Omit<Decision, "id"> }) => {
      item = {
        ...item,
        decisions: [...item.decisions, { ...decision, id: "change" }],
      };
    },
    "benefits.undo": ({ id }: { id: string }) => {
      item = { ...item, decisions: item.decisions.filter((d) => d.id !== id) };
    },
  };
}
