(() => {
  "use strict";

  const form = document.getElementById("delivery-form");
  const deliveryCode = document.getElementById("delivery-code");
  const unlock = document.getElementById("unlock");
  const status = document.getElementById("status");
  const pairing = document.getElementById("pairing");
  const add = document.getElementById("add");
  const manual = document.getElementById("manual");
  const manualKey = document.getElementById("manual-key");
  let transport;

  function readTransport() {
    const fragment = window.location.hash.slice(1);
    window.history.replaceState(null, "", window.location.pathname);
    // Thirty-two bytes end in a partial Base64 sextet with two zero pad bits.
    if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(fragment)) {
      throw new Error("Invalid pairing link");
    }
    const base64 = fragment.replace(/-/g, "+").replace(/_/g, "/") + "=";
    return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  }

  async function openPacket(digits) {
    const encoder = new TextEncoder();
    const password = encoder.encode(digits);
    const subtle = window.crypto.subtle;
    let derived;
    let plaintext;
    try {
      const material = await subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
      derived = new Uint8Array(await subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: transport }, material, 512
      ));
      const name = Array.from(derived.subarray(0, 32), n => n.toString(16).padStart(2, "0")).join("");
      const url = new URL(name + ".bin", window.location.href);
      const response = await fetch(url, {
        mode: "same-origin", credentials: "same-origin", cache: "no-store",
        referrerPolicy: "no-referrer", redirect: "error"
      });
      if (!response.ok) throw new Error("Pairing unavailable");
      const packet = new Uint8Array(await response.arrayBuffer());
      if (packet.length !== 60) throw new Error("Invalid packet");
      const key = await subtle.importKey("raw", derived.subarray(32), "AES-GCM", false, ["decrypt"]);
      plaintext = new Uint8Array(await subtle.decrypt({
        name: "AES-GCM", iv: packet.subarray(0, 12), tagLength: 128,
        additionalData: encoder.encode("AsmBlog phone pairing v1")
      }, key, packet.subarray(12)));
      const secret = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
      if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error("Invalid key");
      return secret;
    } finally {
      password.fill(0);
      if (derived) derived.fill(0);
      if (plaintext) plaintext.fill(0);
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!transport || unlock.disabled) return;
    const digits = deliveryCode.value.replace(/ /g, "");
    if (!/^[0-9]{12}$/.test(digits)) {
      status.textContent = "请输入控制台上的全部 12 位数字，可以用空格分组。";
      deliveryCode.focus();
      return;
    }
    unlock.disabled = true;
    deliveryCode.disabled = true;
    status.textContent = "正在解锁配对密钥…";
    try {
      manualKey.value = await openPacket(digits);
    } catch {
      unlock.disabled = false;
      deliveryCode.disabled = false;
      status.textContent = "无法解锁。请核对 12 位数字和网络连接。如果控制台上的配对已过期，请重新开始。";
      deliveryCode.focus();
      deliveryCode.select();
      return;
    }
    deliveryCode.value = "";
    transport.fill(0);
    transport = null;
    form.hidden = true;
    pairing.hidden = false;
    status.textContent = "";
    add.focus();
  });

  add.addEventListener("click", () => {
    if (manualKey.value) {
      window.location.assign("otpauth://totp/AsmBlog:Studio?secret=" + manualKey.value
        + "&issuer=AsmBlog&algorithm=SHA1&digits=6&period=30");
    }
  });

  document.getElementById("copy").addEventListener("click", async () => {
    if (!manualKey.value) return;
    try {
      await navigator.clipboard.writeText(manualKey.value);
      if (!pairing.hidden) status.textContent = "已复制密钥。请切换到验证器并粘贴。";
    } catch {
      if (pairing.hidden) return;
      manual.open = true;
      manualKey.focus();
      manualKey.select();
      status.textContent = "请长按选中的密钥，选择「复制」。";
    }
  });

  manualKey.addEventListener("click", () => manualKey.select());
  document.getElementById("clear").addEventListener("click", () => {
    manualKey.value = "";
    manual.open = false;
    pairing.hidden = true;
    status.textContent = "本页密钥已清除，可以关闭此页。";
    status.focus();
  });

  try {
    transport = readTransport();
  } catch {
    status.textContent = "请重新打开收到的原始配对链接。刷新页面后需要再次打开原始链接。";
    return;
  }
  if (!window.isSecureContext || !window.crypto || !window.crypto.subtle) {
    transport.fill(0);
    transport = null;
    status.textContent = "此浏览器无法安全解锁密钥。请用手机的 Safari、Chrome 或 Edge 重新打开收到的原始配对链接。";
    return;
  }
  unlock.disabled = false;
  deliveryCode.disabled = false;
})();
