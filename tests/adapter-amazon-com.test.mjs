// Il Conto extension: the Amazon.com adapter (adapters/amazon-com, ADR-1004), Amazon's
// one code for every store (tests/helpers/amazon-store.mjs), on its synthetic pages.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapter } from './helpers/harness-x4.mjs';
import { pathsSuite, storeSuite } from './helpers/amazon-store.mjs';

const store = adapter('amazon-com');

pathsSuite(store, adapter('amazon-ca'));

storeSuite(store, {
  currency: 'USD',
  merchant: 'Amazon.com',
  receipts: [
    {
      "lines": [
        [
          "item",
          "Example Puzzle, 500 Pieces",
          "24.00"
        ]
      ],
      "taxes": [
        "1.98"
      ],
      "total": "25.98",
      "charged": "15.98",
      "tenders": [
        "10.00",
        "5.98 on 2026-01-06",
        "10.00 on 2026-01-09"
      ]
    },
    {
      "lines": [
        [
          "item",
          "Synthetic Desk Lamp",
          "24.99"
        ],
        [
          "fee",
          "Shipping & Handling",
          "5.99"
        ],
        [
          "discount",
          "Free Shipping",
          "-5.99"
        ]
      ],
      "taxes": [
        "2.06"
      ],
      "total": "27.05",
      "charged": "27.05",
      "tenders": [
        "27.05 on 2026-03-14 charged 41.20 AUD"
      ]
    }
  ],
  // Its synthetic site has no product pages: every item without a department.
  logs: ["Amazon.com: 2 product pages showed no department: their items have none", "Amazon.com: 1 orders were charged in another currency: each receipt is in USD, as the order is, its card's tender with what it was charged in its own"],
});
