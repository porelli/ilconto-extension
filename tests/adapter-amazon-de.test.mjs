// Il Conto extension: the Amazon.de adapter (adapters/amazon-de, ADR-1004), Amazon's
// one code for every store (tests/helpers/amazon-store.mjs), on its synthetic pages.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapter } from './helpers/harness-x4.mjs';
import { pathsSuite, storeSuite } from './helpers/amazon-store.mjs';

const store = adapter('amazon-de');

pathsSuite(store, adapter('amazon-ca'));

storeSuite(store, {
  currency: 'EUR',
  merchant: 'Amazon.de',
  receipts: [
    {
      "lines": [
        [
          "item",
          "Example Hiking Socks, 2 Pairs",
          "19.98"
        ]
      ],
      "taxes": [],
      "total": "19.98",
      "charged": "10.00",
      "tenders": [
        "9.98"
      ]
    },
    {
      "lines": [
        [
          "item",
          "Synthetic Bread Tin",
          "15.99"
        ],
        [
          "fee",
          "Postage & Packing",
          "3.99"
        ],
        [
          "discount",
          "Promotion Applied",
          "-5.00"
        ]
      ],
      "taxes": [
        "3.19 included"
      ],
      "total": "14.98",
      "charged": "14.98",
      "tenders": []
    }
  ],
  // Its synthetic site has no product pages: every item without a department.
  logs: ["Amazon.de: Your Payments lists no charges for this period", "Amazon.de: 2 product pages showed no department: their items have none"],
});
