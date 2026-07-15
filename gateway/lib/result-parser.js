'use strict';

class ResultParser {
  constructor(nonce, maxBytes) {
    this.start = Buffer.from(`__RELAY_LOGS_LOCAL_${nonce}_BEGIN__\n`);
    this.end = Buffer.from(`__RELAY_LOGS_${nonce}_END__`);
    this.result = Buffer.from(`__RELAY_LOGS_LOCAL_${nonce}_RESULT__`);
    this.maxBytes = maxBytes;
    this.pending = Buffer.alloc(0);
    this.body = [];
    this.bodyBytes = 0;
    this.state = 'start';
  }

  push(chunk) {
    this.pending = Buffer.concat([this.pending, Buffer.from(chunk)]);
    if (this.state === 'start') {
      const index = this.pending.indexOf(this.start);
      if (index < 0) {
        this.keepSuffix(this.start.length - 1);
        return null;
      }
      this.pending = this.pending.subarray(index + this.start.length);
      this.state = 'body';
    }
    if (this.state === 'body') {
      const index = this.pending.indexOf(this.end);
      if (index < 0) {
        this.append(this.pending.subarray(0, Math.max(0, this.pending.length - this.end.length + 1)));
        this.keepSuffix(this.end.length - 1);
        return null;
      }
      this.append(this.pending.subarray(0, index));
      this.pending = this.pending.subarray(index + this.end.length);
      this.state = 'result';
    }
    const index = this.pending.indexOf(this.result);
    if (index < 0) {
      this.keepSuffix(this.result.length - 1);
      return null;
    }
    const start = index + this.result.length;
    const newline = this.pending.indexOf(0x0a, start);
    if (newline < 0) {
      return null;
    }
    const category = this.pending.subarray(start, newline).toString('ascii').replace(/\r$/, '');
    if (!['OK', 'remote_error'].includes(category)) {
      throw new Error('invalid session result');
    }
    this.state = 'done';
    return { category, stdout: Buffer.concat(this.body) };
  }

  append(buffer) {
    if (!buffer.length) {
      return;
    }
    this.bodyBytes += buffer.length;
    if (this.bodyBytes > this.maxBytes) {
      throw new Error('result_too_large');
    }
    this.body.push(buffer);
  }

  keepSuffix(length) {
    if (this.pending.length > length) {
      this.pending = this.pending.subarray(this.pending.length - length);
    }
  }
}

module.exports = { ResultParser };
