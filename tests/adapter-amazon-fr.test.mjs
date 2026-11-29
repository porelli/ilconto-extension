// Il Conto extension: the Amazon.fr adapter (adapters/amazon-fr, ADR-1004), Amazon's
// one code for every store (tests/helpers/amazon-store.mjs), on its synthetic pages.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapter } from './helpers/harness-x4.mjs';
import { pathsSuite, storeSuite } from './helpers/amazon-store.mjs';

const store = adapter('amazon-fr');

pathsSuite(store, adapter('amazon-ca'));

storeSuite(store, {
  currency: 'EUR',
  merchant: 'Amazon.fr',
  receipts: [
    {
      "lines": [
        [
          "item",
          "Example Notebook Set",
          "8.99"
        ],
        [
          "fee",
          "Delivery & Handling",
          "2.99"
        ]
      ],
      "taxes": [],
      "total": "11.98",
      "charged": "11.98",
      "tenders": []
    },
    {
      "lines": [
        [
          "item",
          "Synthetic Cheese Board",
          "34.99"
        ]
      ],
      "taxes": [],
      "total": "34.99",
      "charged": "34.99",
      "tenders": []
    }
  ],
  logs: ["Amazon.fr: 1 orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction"],
});
