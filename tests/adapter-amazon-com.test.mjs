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
        "10.00"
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
      "tenders": []
    }
  ],
  logs: ["Amazon.com: Your Payments didn't open (HTTP 404) at its page 1: the receipts come without their cards", "Amazon.com: 1 orders were charged in another currency: each receipt is in USD, as the order is"],
});
