import assert from 'node:assert/strict'
import test from 'node:test'

const { GeminiImageAdapter } = await import('../src/services/adapters/gemini-image.js')

test('GeminiImageAdapter extracts markdown image url responses', () => {
  const adapter = new GeminiImageAdapter()
  const result = {
    candidates: [
      {
        content: {
          parts: [
            {
              text: '![image](https://oss.example.com/generated/frame.jpg)',
            },
          ],
        },
        finishReason: 'STOP',
      },
    ],
  }

  assert.equal(adapter.extractImageUrl(result), 'https://oss.example.com/generated/frame.jpg')
  assert.deepEqual(adapter.parseGenerateResponse(result), {
    isAsync: false,
    imageUrl: 'https://oss.example.com/generated/frame.jpg',
  })
})
