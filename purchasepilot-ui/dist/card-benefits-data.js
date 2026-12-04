export const CARD_BENEFITS_REVIEWED = 'December 3, 2026';

export const CARD_ISSUERS = {
  'american-express': {
    name: 'American Express',
    website: 'https://www.americanexpress.com/us/credit-cards/',
    offers: ['Amex Offers', 'Add an available offer to your eligible card before making the qualifying purchase.', 'https://www.americanexpress.com/en-us/benefits/offers/'],
    products: {
      'blue-cash-everyday': {
        name: 'Blue Cash Everyday',
        source: 'https://www.americanexpress.com/us/credit-cards/card/blue-cash-everyday/',
        rates: [
          ['3%', 'U.S. supermarkets, U.S. gas stations, and U.S. online retail. Each category has its own $6,000 annual purchase cap, then 1%.'],
          ['1%', 'Other eligible purchases.'],
        ],
        benefits: ['Up to $7 per month in Disney streaming statement credits on eligible U.S. subscriptions after enrollment.'],
        redemption: 'Earn Reward Dollars. Check your account for statement credit and other redemption options.',
      },
      'gold': {
        name: 'Gold Card',
        source: 'https://www.americanexpress.com/us/credit-cards/card/gold-card/',
        rates: [
          ['5×', 'Points on prepaid hotels booked through Amex Travel or its app.'],
          ['4×', 'Points at restaurants worldwide on up to $50,000 a calendar year, then 1×.'],
          ['4×', 'Points at U.S. supermarkets on up to $25,000 a calendar year, then 1×.'],
          ['3×', 'Points on flights booked directly with airlines or through Amex Travel.'],
          ['2×', 'Points on eligible prepaid car rentals and cruises booked through Amex Travel.'],
          ['1×', 'Points on other eligible purchases.'],
        ],
        benefits: ['Dining, Uber Cash, Resy, and Dunkin’ benefits have separate limits and eligibility rules. Some require enrollment.'],
        redemption: 'Use Membership Rewards points for eligible travel and other rewards, or transfer them to participating travel partners.',
      },
    },
  },
  'bank-of-america': {
    name: 'Bank of America',
    website: 'https://www.bankofamerica.com/credit-cards/',
    offers: ['BankAmeriDeals', 'Choose offers in Rewards & Deals and check which cards qualify before paying.', 'https://promotions.bankofamerica.com/en/deals'],
    products: {
      'customized-cash': {
        name: 'Customized Cash Rewards',
        source: 'https://www.bankofamerica.com/credit-cards/products/cash-back-credit-card/',
        rates: [
          ['3%', 'Standard cash back rate in your selected category. First-year promotional rates may differ.'],
          ['2%', 'Cash back at grocery stores and wholesale clubs. The 3% and 2% categories share a $2,500 quarterly purchase cap.'],
          ['1%', 'Other purchases and eligible spending above the combined cap.'],
        ],
        redemption: 'Review BofA Rewards eligibility and available cash rewards redemption choices in your account.',
      },
    },
  },
  'capital-one': {
    name: 'Capital One',
    website: 'https://www.capitalone.com/credit-cards/compare/',
    offers: ['Capital One Offers', 'Sign in to see eligible retailers and follow the offer instructions before shopping.', 'https://www.capitalone.com/learn-grow/money-management/capital-one-offers/'],
    products: {
      'savor': {
        name: 'Savor',
        source: 'https://www.capitalone.com/credit-cards/savor/',
        rates: [
          ['8%', 'Cash back on eligible Capital One Entertainment purchases.'],
          ['5%', 'Cash back on eligible hotels, vacation rentals, and rental cars booked through Capital One Travel.'],
          ['3%', 'Cash back on dining, entertainment, eligible streaming, and at qualifying grocery stores.'],
          ['1%', 'Cash back on other eligible purchases.'],
        ],
        redemption: 'Review your cash rewards for statement credit and other redemption choices.',
      },
      'quicksilver': {
        name: 'Quicksilver',
        source: 'https://www.capitalone.com/credit-cards/quicksilver/',
        rates: [
          ['5%', 'Cash back on eligible Capital One Entertainment purchases and eligible hotels, vacation rentals, and rental cars booked through Capital One Travel.'],
          ['1.5%', 'Cash back on other eligible purchases.'],
        ],
        redemption: 'Review your cash rewards for statement credit and other redemption choices.',
      },
      'venture': {
        name: 'Venture Rewards',
        source: 'https://www.capitalone.com/credit-cards/venture/',
        rates: [
          ['5×', 'Miles on eligible hotels, vacation rentals, and rental cars booked through Capital One Travel.'],
          ['2×', 'Miles on other eligible purchases.'],
        ],
        benefits: ['Up to $120 in statement credit for an eligible Global Entry or TSA PreCheck application charged to the card.'],
        redemption: 'Use miles for eligible travel purchases, Capital One Travel bookings, or transfers to participating travel partners.',
      },
    },
  },
  chase: {
    name: 'Chase',
    website: 'https://creditcards.chase.com/',
    offers: ['Chase Offers', 'Select your card in the Chase app or online account, then add an offer before shopping.', 'https://www.chase.com/personal/merchant-offers'],
    products: {
      'freedom-unlimited': {
        name: 'Freedom Unlimited',
        source: 'https://creditcards.chase.com/cash-back-credit-cards/freedom/unlimited',
        rates: [
          ['5%', 'Cash back on eligible travel purchased through Chase Travel.'],
          ['3%', 'Cash back on dining and eligible drugstore purchases.'],
          ['1.5%', 'Cash back on other eligible purchases.'],
        ],
        redemption: 'Earn Ultimate Rewards points. Check your account for cash back, travel, and other redemption options.',
      },
      'freedom-flex': {
        name: 'Freedom Flex',
        source: 'https://creditcards.chase.com/cash-back-credit-cards/freedom/flex',
        rates: [
          ['5%', 'Cash back on up to $1,500 in combined purchases in rotating bonus categories each quarter you activate.'],
          ['5%', 'Cash back on eligible travel purchased through Chase Travel.'],
          ['3%', 'Cash back on dining and eligible drugstore purchases.'],
          ['1%', 'Cash back on other eligible purchases.'],
        ],
        benefits: ['Check the current quarterly categories and activate them through Chase.'],
        redemption: 'Earn Ultimate Rewards points. Check your account for cash back, travel, and other redemption options.',
      },
      'sapphire-preferred': {
        name: 'Sapphire Preferred',
        source: 'https://creditcards.chase.com/rewards-credit-cards/sapphire/preferred',
        rates: [
          ['5×', 'Points on eligible travel purchased through Chase Travel.'],
          ['3×', 'Points on dining, gas, EV charging, and qualifying online grocery, streaming, and vacation home purchases.'],
          ['2×', 'Points on other eligible travel.'],
          ['1×', 'Points on other eligible purchases outside bonus categories.'],
        ],
        benefits: ['The current product terms list up to $100 in Chase Travel hotel credits per account anniversary year. Check your account for your credit and travel protections.'],
        publicOffers: [
          { text: 'Earn 5× total points on qualifying Lyft rides.', through: '2027-09-30' },
        ],
        redemption: 'Redeem Ultimate Rewards points through Chase or transfer them to participating travel partners.',
      },
    },
  },
  citi: {
    name: 'Citi',
    website: 'https://www.citi.com/credit-cards/',
    offers: ['Citi Merchant Offers', 'Check the offers in your Citi account. Enroll before making an eligible purchase where required.', 'https://www.citi.com/credit-cards/citi-double-cash-credit-card'],
    products: {
      'double-cash': {
        name: 'Double Cash',
        source: 'https://www.citi.com/credit-cards/citi-double-cash-credit-card',
        rates: [
          ['5%', 'Total cash back on eligible hotels, rental cars, and attractions through Citi Travel.'],
          ['2%', 'Total cash back on other eligible purchases. Earn 1% when you buy and another 1% as you pay.'],
        ],
        redemption: 'Earn ThankYou Points and redeem for cash back or other available rewards.',
      },
      'custom-cash': {
        name: 'Custom Cash',
        source: 'https://www.citi.com/credit-cards/citi-custom-cash-credit-card',
        rates: [
          ['5%', 'Cash back on up to $500 spent in your top eligible category each billing cycle, then 1%.'],
          ['1%', 'Cash back on other eligible purchases.'],
        ],
        redemption: 'Earn ThankYou Points and redeem for cash back or other available rewards.',
      },
    },
  },
  discover: {
    name: 'Discover',
    website: 'https://www.discover.com/credit-cards/',
    offers: ['Discover 5% calendar', 'Check the current rotating categories and your activation status for an eligible Discover card.', 'https://www.discover.com/credit-cards/cash-back/cashback-calendar.html'],
    products: {
      'it-cash-back': {
        name: 'Discover it Cash Back',
        source: 'https://www.discover.com/credit-cards/cash-back/it-card/',
        rates: [
          ['5%', 'Cash back on up to $1,500 in eligible purchases in rotating categories each quarter you activate.'],
          ['1%', 'Cash back on other purchases and eligible spending above the quarterly cap.'],
        ],
        publicOffers: [
          {
            text: 'Activate 5% cash back on up to $1,500 in combined eligible restaurant, entertainment, and utility purchases.',
            from: '2026-10-01',
            through: '2026-12-31',
            source: 'https://www.discover.com/credit-cards/cash-back/cashback-calendar.html',
          },
        ],
        redemption: 'Use Cashback Bonus for eligible redemptions such as a statement credit or gift cards.',
      },
    },
  },
  'navy-federal': {
    name: 'Navy Federal Credit Union',
    website: 'https://www.navyfederal.org/loans-cards/credit-cards.html',
    offers: ['Navy Federal rewards', 'Check your account for available Member Deals and card-specific redemption options.', 'https://www.navyfederal.org/loans-cards/credit-cards/cardholder-resources/redeem-rewards.html'],
    products: {
      'cash-rewards': {
        name: 'cashRewards',
        source: 'https://www.navyfederal.org/loans-cards/credit-cards/cash-rewards.html',
        rates: [['1.5%', 'Cash back on eligible purchases.']],
        redemption: 'View and redeem cash rewards through Navy Federal online or in the app.',
      },
      'cash-rewards-plus': {
        name: 'cashRewards Plus',
        source: 'https://www.navyfederal.org/loans-cards/credit-cards/cash-rewards.html',
        rates: [['2%', 'Cash back on eligible purchases.']],
        redemption: 'View and redeem cash rewards through Navy Federal online or in the app.',
      },
    },
  },
  pnc: {
    name: 'PNC',
    website: 'https://www.pnc.com/en/personal-banking/banking/credit-cards.html',
    offers: ['PNC Purchase Payback', 'Check enrollment and card eligibility for merchant offers in PNC Online Banking or the PNC app.', 'https://www.pnc.com/en/personal-banking/banking/rewards/pnc-purchase-payback.html'],
    products: {
      'cash-unlimited': {
        name: 'Cash Unlimited',
        source: 'https://www.pnc.com/en/personal-banking/banking/credit-cards/pnc-cash-unlimited-visa-credit-card.html',
        rates: [['2%', 'Cash back on eligible purchases.']],
        redemption: 'Use the PNC Rewards Center for statement credit and other available redemption options.',
      },
    },
  },
  'td-bank': {
    name: 'TD Bank',
    website: 'https://www.td.com/us/en/personal-banking/credit-cards',
    offers: ['TD Cash card benefits', 'For an eligible TD Cash card, use the Rewards site from Online Banking or the TD app to manage categories.', 'https://www.td.com/us/en/personal-banking/credit-cards/my-td-cash-credit-card'],
    products: {
      'td-cash': {
        name: 'TD Cash',
        source: 'https://www.td.com/us/en/personal-banking/credit-cards/cash-card',
        rates: [
          ['3% / 2%', 'Cash back on the two eligible spending categories you choose each quarter.'],
          ['1%', 'Cash back on other eligible purchases.'],
        ],
        redemption: 'Open TD Rewards from Online Banking or the app to see your balance and redemption options.',
      },
    },
  },
  'us-bank': {
    name: 'U.S. Bank',
    website: 'https://www.usbank.com/credit-cards.html',
    offers: ['Cash+ Rewards Center', 'For an eligible Cash+ card, choose and activate bonus categories in the Rewards Center.', 'https://rewards.usbank.com/benefits/card/CashPlusBenefits'],
    products: {
      'cash-plus': {
        name: 'Cash+ Visa Signature',
        source: 'https://www.usbank.com/credit-cards/cash-plus-visa-signature-credit-card.html',
        rates: [
          ['5%', 'Cash back on the first $2,000 in combined eligible quarterly purchases in two categories you choose and activate.'],
          ['2%', 'Cash back in one eligible everyday category you choose and activate.'],
          ['1%', 'Cash back on other eligible purchases outside bonus categories.'],
        ],
        redemption: 'See the Rewards Center for statement credit and other available redemption options.',
      },
    },
  },
  'washington-trust': {
    name: 'Washington Trust',
    website: 'https://www.washtrust.com/personal/credit-cards',
    offers: ['Washington Trust card benefits', 'Open the issuer’s card information to find rewards and cardholder resources for your product.', 'https://www.washtrust.com/personal/credit-cards'],
    products: {
      'max-cash-preferred': {
        name: 'Max Cash Preferred',
        source: 'https://card.myaccountaccess.com/credit/elanmicro/pdfs/categories_max_cash_preferred_visa.pdf',
        rates: [
          ['5%', 'Cash back on up to $2,000 in combined eligible purchases each quarter in two selected categories.'],
          ['2%', 'Cash back in one eligible everyday category you choose.'],
          ['1%', 'Cash back on other eligible purchases.'],
        ],
        redemption: 'Check the card’s rewards portal for available cash back and redemption options.',
      },
    },
  },
  'wells-fargo': {
    name: 'Wells Fargo',
    website: 'https://www.wellsfargo.com/credit-cards/',
    offers: ['My Wells Fargo Deals', 'Check the Deals area in Wells Fargo Online or the app for offers available on your eligible card.', 'https://www.wellsfargo.com/assets/pdf/personal/my-wells-fargo-deals/terms-and-conditions-english.pdf'],
    products: {
      'active-cash': {
        name: 'Active Cash',
        source: 'https://creditcards.wellsfargo.com/active-cash-credit-card/',
        rates: [['2%', 'Cash rewards on eligible purchases, with no rotating categories to activate.']],
        benefits: ['Cell phone protection may apply when you pay the monthly bill with the card. Coverage limits and a deductible apply.'],
        redemption: 'Use your Wells Fargo Rewards account to check cash redemption choices.',
      },
    },
  },
};

export function cardIssuer(id) {
  return Object.hasOwn(CARD_ISSUERS, id) ? CARD_ISSUERS[id] : undefined;
}

export function cardProduct(issuer, id) {
  const products = cardIssuer(issuer)?.products;
  return products && Object.hasOwn(products, id) ? products[id] : undefined;
}

export function activeCardOffers(product, date) {
  return (product?.publicOffers || []).filter(offer => (!offer.from || date >= offer.from) && date <= offer.through);
}

export const CARD_BENEFITS_LINKS = new Set(Object.values(CARD_ISSUERS).flatMap(issuer => [
  issuer.website, issuer.offers[2], ...Object.values(issuer.products).flatMap(product => [
    product.source, ...(product.publicOffers || []).map(offer => offer.source || product.source),
  ]),
]));
