import type { Perk, Product } from "./types.ts";

const refresh = "2025-09-18";
const platinumTerms =
  "https://global.americanexpress.com/card-benefits/terms/platinum";
const sapphireTerms =
  "https://creditcards.chase.com/rewards-credit-cards/sapphire/preferred";
const sapphireRefresh = "2026-06-15";
const annualFee = /\b(?:renewal|annual) (?:membership |card )?fee\b/iu;

// The refresh is the earliest verified version. Don't project its caps into earlier years.
function platinumCredit(perk: Perk): Perk {
  return {
    kind: "credit",
    from: refresh,
    waitDays: 56,
    url: platinumTerms,
    ...perk,
  };
}

const hotel = platinumCredit({
  id: "hotel",
  name: "Amex Travel hotel",
  cadence: "half",
  cap: 30_000,
  terms:
    "Prepay a Fine Hotels + Resorts stay or at least two nights in The Hotel Collection through Amex Travel. Verify the booking program.",
  purchase:
    /\b(?:amex|american express) travel.{1,24}\b(?:hotel|lodging)|\bfine hotels? (?:and|\+|&) resorts?\b|\bthe hotel collection\b/iu,
  credit: /\b(?:platinum|amex) (?:travel )?hotel credit\b/iu,
  url: "https://www.americanexpress.com/us/credit-cards/card/platinum/",
});

export const platinum: Product = {
  id: "amex-platinum",
  name: "American Express Platinum",
  price: 89_500,
  billing: "year",
  fee: annualFee,
  url: "https://www.americanexpress.com/us/credit-cards/card/platinum/",
  checked: "2026-12-31",
  perks: [
    platinumCredit({
      id: "saks",
      name: "Saks Fifth Avenue",
      cadence: "half",
      cap: 5000,
      enrollment: true,
      from: "2026-01-01",
      until: "2026-06-30",
      terms:
        "The final $50 allowance covered eligible purchases at Saks Fifth Avenue through June 2026 after enrollment. The benefit ended July 1, 2026.",
      purchase: /\bsaks (?:fifth|5th) (?:avenue|ave)\b/iu,
      credit: /\b(?:amex|platinum) saks(?: fifth avenue)? credit\b/iu,
      url: "https://global.americanexpress.com/card-benefits/view-all/platinum?linknav=en-US-oneAmex-axpSearchResults-1&searchresult=airline+preference",
    }),
    platinumCredit({
      id: "lululemon",
      name: "lululemon",
      cadence: "quarter",
      cap: 7500,
      enrollment: true,
      terms:
        "Enroll once. The allowance resets quarterly. Buy directly from a US store, site or app. Gift cards and outlets are excluded. Wallet payments can prevent matching. Recheck enrollment after a card replacement.",
      purchase: /\blulu\s?lemon\b/iu,
      credit: /\b(?:platinum|amex) lululemon credit\b/iu,
    }),
    platinumCredit({
      id: "digital",
      name: "Digital entertainment",
      cadence: "month",
      cap: 2500,
      enrollment: true,
      terms:
        "Enroll and pay participating providers directly. Eligible subscriptions share a monthly cap. App store billing and third-party bundles can be excluded.",
      purchase:
        /\b(?:disney(?:plus|\+|\splus)|hulu|espn(?:plus|\+)|paramount(?:plus|\+)|peacock|(?:the )?new york times|nytimes|ny times|wall street journal|wsj|youtube (?:premium|tv|music))(?=\W|$)/iu,
      credit: /\b(?:platinum|amex) digital entertainment credit\b/iu,
      url: "https://global.americanexpress.com/card-benefits/detail/digital-entertainment/platinum",
    }),
    platinumCredit({
      id: "resy",
      name: "Resy dining",
      cadence: "quarter",
      cap: 10_000,
      enrollment: true,
      terms:
        "Enroll, then pay directly at an eligible US Resy restaurant. Verify participation on the date of the meal. A reservation alone does not qualify.",
      purchase: /\bresy\b/iu,
      credit: /\b(?:platinum|amex) resy credit\b/iu,
    }),
    { ...hotel, until: "2026-12-31" },
    {
      ...hotel,
      from: "2027-01-01",
      terms:
        "Prepay at least two nights through Amex Travel in either Fine Hotels + Resorts or The Hotel Collection.",
    },
    platinumCredit({
      id: "uber-one",
      name: "Uber One",
      cadence: "year",
      cap: 12_000,
      terms:
        "Pay for an auto-renewing US Uber One membership with Platinum. Ride and meal charges do not qualify.",
      purchase: /\buber\s?one\b/iu,
      credit: /\b(?:platinum|amex) uber one credit\b/iu,
    }),
    platinumCredit({
      id: "clear",
      name: "CLEAR+",
      cadence: "year",
      cap: 21_900,
      terms:
        "Use the card for an eligible CLEAR+ membership. Only membership fees qualify.",
      purchase: /\bclear(?:plus|\+|\splus|\s?me\.com|\s?membership)/iu,
      credit: /\b(?:amex|platinum) clear(?:\s?plus|\+)? credit\b/iu,
    }),
    platinumCredit({
      id: "travel-id",
      name: "Global Entry or TSA PreCheck",
      cadence: "fourYears",
      cap: 12_000,
      terms:
        "One qualifying application per card, up to $120 for Global Entry or $85 for TSA PreCheck. Check the next eligible date in Amex before renewing.",
      purchase:
        /\b(?:global entry|tsa\s?pre\s?check|uscustoms trustedtraveler|cbp trusted traveler)\b/iu,
      credit:
        /\b(?:amex|platinum) (?:global entry(?: or tsa precheck)?|tsa precheck) credit\b/iu,
    }),
    platinumCredit({
      id: "airline",
      name: "Airline incidentals",
      cadence: "year",
      cap: 20_000,
      enrollment: true,
      terms:
        "Select one airline in Amex before paying that airline for eligible incidentals such as checked bags. Tickets and upgrades are excluded.",
      purchase:
        /\b(?:bag(?:gage)? fee|checked bag|in[- ]?flight (?:food|beverage)|seat assignment)\b/iu,
      credit: /\b(?:amex|platinum) airline (?:fee|incidental) credit\b/iu,
    }),
    platinumCredit({
      id: "walmart",
      name: "Walmart+ membership",
      cadence: "month",
      cap: 1295,
      terms:
        "Pay the monthly Walmart+ fee with Platinum. Amex also covers eligible tax beyond the displayed base allowance. Annual plans and add-ons are excluded.",
      purchase: /\b(?:walmart\+|walmart plus|wm\+ membership)/iu,
      credit:
        /\b(?:amex|platinum) walmart(?:\+| plus)? (?:membership )?credit\b/iu,
    }),
    platinumCredit({
      id: "equinox",
      name: "Equinox",
      cadence: "year",
      cap: 30_000,
      enrollment: true,
      terms:
        "Enroll and pay for an eligible US Equinox club membership or Equinox+ subscription directly.",
      purchase: /\bequinox\b/iu,
      credit: /\b(?:amex|platinum) equinox credit\b/iu,
    }),
    platinumCredit({
      id: "oura",
      name: "Oura Ring",
      cadence: "year",
      cap: 20_000,
      enrollment: true,
      terms:
        "Enroll and buy an eligible ring directly at ouraring.com. Subscriptions and accessories are excluded.",
      purchase: /\boura\s?ring\b/iu,
      credit: /\b(?:amex|platinum) oura(?: ring)? credit\b/iu,
    }),
    {
      id: "uber-cash",
      name: "Uber Cash",
      cadence: "month",
      cap: 1500,
      decemberCap: 3500,
      kind: "manual",
      from: refresh,
      enrollment: true,
      terms:
        "Add Platinum to Uber and choose an eligible Amex card for US rides and orders. Use $15 monthly plus an extra $20 in December. Check usage in Uber.",
    },
    {
      id: "lounges",
      name: "Airport lounges",
      cadence: "year",
      cap: null,
      kind: "manual",
      from: refresh,
      terms:
        "Check entry and guest rules for Centurion Lounges. Enroll for Priority Pass Select. Delta Sky Club includes 10 visits per benefit year on eligible itineraries.",
    },
    {
      id: "gold-status",
      name: "Hotel status",
      cadence: "year",
      cap: null,
      kind: "manual",
      from: refresh,
      enrollment: true,
      terms:
        "Enroll separately in Hilton Honors Gold and Marriott Bonvoy Gold Elite. Confirm status with each hotel program.",
    },
    {
      id: "travel-points",
      name: "Travel points",
      cadence: "year",
      cap: null,
      kind: "manual",
      from: refresh,
      terms:
        "Earn 5 points per dollar on up to $500,000 in eligible flights booked directly or through Amex Travel each calendar year, plus 5 points per dollar on eligible prepaid hotels through Amex Travel.",
    },
    {
      id: "rental-protection",
      name: "Premium Car Rental Protection",
      cadence: "year",
      cap: null,
      kind: "manual",
      enrollment: true,
      url: "https://www.americanexpress.com/en-us/insurance/premium-car-rental-protection/",
      terms:
        "Optional paid coverage. Check enrollment, the per-rental premium and exclusions before renting.",
    },
  ],
};

const chaseHotel: Perk = {
  id: "hotel",
  name: "Chase Travel hotel",
  cadence: "anniversary",
  cap: 10_000,
  kind: "credit",
  waitDays: 28,
  from: sapphireRefresh,
  terms:
    "Book a hotel through Chase Travel. Confirm the balance and anniversary statement date in Chase. The reimbursed portion earns no points.",
  purchase: /\bchase travel.{1,24}\b(?:hotel|lodging)\b/iu,
  credit:
    /\b(?:chase travel |sapphire preferred |annual )(?:annual )?hotel credit\b/iu,
};

export const sapphire: Product = {
  id: "sapphire-preferred",
  name: "Chase Sapphire Preferred",
  price: 9500,
  billing: "year",
  fee: annualFee,
  url: sapphireTerms,
  checked: "2026-12-31",
  perks: [
    chaseHotel,
    {
      id: "travel-id",
      name: "Global Entry, TSA PreCheck or NEXUS",
      cadence: "fourYears",
      cap: 12_000,
      from: sapphireRefresh,
      kind: "credit",
      terms:
        "One application fee every four years through an eligible enrollment provider. Allow up to two billing cycles.",
      purchase:
        /\b(?:global entry|tsa\s?pre\s?check|nexus application|cbp trusted traveler)\b/iu,
      credit:
        /\b(?:global entry|tsa precheck|nexus)(?: application)?(?: fee)? credit\b/iu,
    },
    {
      id: "dashpass",
      name: "DoorDash discount",
      cadence: "month",
      cap: 1000,
      enrollment: true,
      kind: "manual",
      from: sapphireRefresh,
      terms:
        "Activate DashPass by December 31, 2029 for coverage through that date or 12 months, whichever is longer. Select the discount on one eligible non-restaurant order each month and pay with the enrolled card.",
    },
    {
      id: "apple-tv",
      name: "Apple TV",
      cadence: "once",
      cap: null,
      enrollment: true,
      kind: "manual",
      from: sapphireRefresh,
      until: "2026-12-31",
      url: "https://media.chase.com/news/Meet-the-New-Chase-Sapphire-Preferred",
      terms:
        "Activate in Chase by December 31, 2026 for one year of Apple TV. Check your subscription for the actual renewal date.",
    },
    {
      id: "points",
      name: "Ultimate Rewards",
      cadence: "year",
      cap: null,
      kind: "manual",
      from: sapphireRefresh,
      terms:
        "5× on eligible Chase Travel purchases, 3× on dining, eligible online groceries, select streaming, gas, EV charging and select vacation rentals, 2× on other travel.",
    },
    {
      id: "rental",
      name: "Rental car protection",
      cadence: "year",
      cap: null,
      kind: "manual",
      url: "https://www.chase.com/sapphire-cards/personal/preferred",
      terms:
        "Pay the full rental with this card and decline the agency’s collision coverage. Primary theft and collision protection up to $60,000 applies to eligible rentals. Check vehicle and location exclusions.",
    },
  ],
};
