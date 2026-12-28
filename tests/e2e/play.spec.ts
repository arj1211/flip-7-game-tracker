import { expect, test } from '@playwright/test'

test('mode select shows all four modes', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Flip 7' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Score tracker/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Play vs bots/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Local multiplayer/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Online multiplayer/ })).toBeVisible()
})

test('vs bots game starts and shows the table', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Play vs bots/ }).click()
  await page.getByPlaceholder('Your name').fill('Ana')
  await page.getByLabel(/Bots/).fill('2')
  await page.getByRole('button', { name: 'Start game' }).click()
  await expect(page.getByText(/Round 1 · target 200/)).toBeVisible()
  await expect(page.getByLabel('Game log')).toBeVisible()
  await expect(page.getByText('Nova').first()).toBeVisible()
})

test('local multiplayer game starts with named players', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Local multiplayer/ }).click()
  await page.getByPlaceholder('Player 1').fill('Ana')
  await page.getByPlaceholder('Player 2').fill('Ben')
  await page.getByRole('button', { name: 'Start game' }).click()
  await expect(page.getByText(/Round 1 · target 200/)).toBeVisible()
  await expect(page.getByText('Ana').first()).toBeVisible()
  await expect(page.getByText('Ben').first()).toBeVisible()
})

test('score tracker setup opens', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Score tracker/ }).click()
  await expect(page.getByRole('heading', { name: 'New game' })).toBeVisible()
})

test('online screen shows create and join, room deep link pre-fills code', async ({ page }) => {
  await page.goto('/?room=ABC12')
  await expect(page.getByRole('button', { name: 'Create room' })).toBeVisible()
  await expect(page.getByPlaceholder('Room code')).toHaveValue('ABC12')
})
