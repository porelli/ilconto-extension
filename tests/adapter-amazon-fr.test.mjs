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
          "7.49"
        ],
        [
          "fee",
          "Delivery & Handling",
          "2.49"
        ]
      ],
      "taxes": [
        "1.70"
      ],
      "total": "11.68",
      "charged": "11.68",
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
      "taxes": [
        "5.83 included"
      ],
      "total": "34.99",
      "charged": "34.99",
      "tenders": []
    }
  ],
  // Its synthetic site has no product pages: every item without a department.
  logs: ["Amazon.fr: Your Payments lists no charges for this period", "Amazon.fr: 2 product pages showed no department: their items have none", "Amazon.fr: 1 orders' items, at the prices their page shows, don't make the order's own item subtotal (today's prices, another country's tax, or before tax): their lines share that subtotal, without a unit price", "Amazon.fr: 1 orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction"],
});
