// A hand-written stand-in for the Anthropic client: messages.parse answers from a list of replies.
export function createFakeClaude(replies = []) {
  const calls = [];
  let next = 0;
  const client = {
    messages: {
      async parse(params) {
        calls.push(params);
        if (next >= replies.length) throw new Error('fake claude: no reply left');
        const r = replies[next++];
        if (r instanceof Error) throw r;
        return r;
      },
    },
  };
  return { client, calls };
}
