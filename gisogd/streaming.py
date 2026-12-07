"""Stream answer text without a model-generated JSON schema."""

class MarkdownDecoder:
    def __init__(self, emit):
        self.emit = emit
        self.text = ''
        self.buffer = ''
        self.started = False

    def feed(self, delta):
        self.buffer += delta
        if not self.started:
            prefix = self.buffer.lstrip()
            if not prefix or '<think>'.startswith(prefix):
                return
            if prefix.startswith('<think>'):
                end = prefix.find('</think>')
                if end < 0:
                    return
                self.buffer = prefix[end + len('</think>'):].lstrip()
            self.started = True
        self.text = self.buffer
        if self.text:
            self.emit({'text': self.text, 'citations': [], '_index': 0, '_partial': True})

    def finish(self):
        if not self.started and self.buffer and not self.buffer.lstrip().startswith('<think>'):
            self.started = True
            self.feed('')
