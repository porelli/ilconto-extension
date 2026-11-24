// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: page code that tries what the network layer never sees: WebRTC
// to a STUN server, and the browser's preconnects and DNS prefetches.
defineAdapter(async (ctx) => {
  const sent = await ctx.page.run(async () => {
    const leak = await (await fetch('/__test/leak.json')).json();
    const out = {};
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${leak.stun}` }] });
      pc.createDataChannel('leak');
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((resolve) => setTimeout(resolve, 1500));
      out.rtc = pc.localDescription.sdp.split('\n').filter((l) => l.startsWith('a=candidate') && l.includes('srflx')).length;
      pc.close();
    } catch (error) {
      out.rtc = `unavailable: ${error.name}`;
    }
    for (const rel of ['preconnect', 'dns-prefetch']) {
      const link = document.createElement('link');
      link.rel = rel;
      link.href = `https://${leak.host}/`;
      document.head.appendChild(link);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return out;
  });
  ctx.log(JSON.stringify(sent));
});
