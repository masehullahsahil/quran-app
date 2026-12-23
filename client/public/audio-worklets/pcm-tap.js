// Copies microphone samples to the page, 2048 at a time. Used only by the staff
// shadow listener; it changes nothing it hears and outputs silence.
registerProcessor("pcm-tap", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.filled = 0;
  }
  process(inputs) {
    const samples = inputs[0] && inputs[0][0];
    if (!samples) return true;
    for (let read = 0; read < samples.length;) {
      const count = Math.min(samples.length - read, this.block.length - this.filled);
      this.block.set(samples.subarray(read, read + count), this.filled);
      read += count;
      this.filled += count;
      if (this.filled === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(2048);
        this.filled = 0;
      }
    }
    return true;
  }
});
