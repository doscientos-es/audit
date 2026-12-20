import { expect, it, vi } from 'vitest'

import { createAuditReader } from '../src'
it('rejects invalid page inputs before calling the database', async () => {
  const rpc = vi.fn()
  await expect(createAuditReader(rpc).list({ scope: 'a', limit: 500 })).rejects.toThrow()
  expect(rpc).not.toHaveBeenCalled()
})
it('does not leak underlying backend errors', async () => {
  const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'confidential' } })
  await expect(createAuditReader(rpc).list({ scope: 'a' })).rejects.toThrow('Audit list failed')
})

it('requests capability and uses own view by default', async () => {
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data: 'team', error: null })
    .mockResolvedValueOnce({ data: [], error: null })
  const reader = createAuditReader(rpc)
  expect(await reader.getAccess('tenant')).toBe('team')
  expect(rpc).toHaveBeenNthCalledWith(1, 'doscientos_audit_access', { p_scope: 'tenant' })
  await reader.list({ scope: 'tenant' })
  expect(rpc).toHaveBeenNthCalledWith(
    2,
    'doscientos_audit_list',
    expect.objectContaining({ p_view: 'own' }),
  )
})

it('normalizes rejected transport promises without exposing confidential errors', async () => {
  const rpc = vi.fn().mockRejectedValue(new Error('confidential url'))
  const reader = createAuditReader(rpc)
  await expect(reader.list({ scope: 'a' })).rejects.toThrow('Audit list failed')
  await expect(reader.getAccess('a')).rejects.toThrow('Audit access failed')
})
