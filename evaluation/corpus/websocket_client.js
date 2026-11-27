/**
 * WebSocket client that reconnects automatically after the connection drops,
 * waiting longer after each consecutive failure.
 */
export class ReconnectingSocket {
  constructor(url, onMessage) {
    this.url = url;
    this.onMessage = onMessage;
    this.failures = 0;
    this.connect();
  }

  connect() {
    this.socket = new WebSocket(this.url);
    this.socket.onopen = () => (this.failures = 0);
    this.socket.onmessage = (event) => this.onMessage(JSON.parse(event.data));
    this.socket.onclose = () => {
      this.failures += 1;
      setTimeout(() => this.connect(), Math.min(30000, 500 * 2 ** this.failures));
    };
  }
}
