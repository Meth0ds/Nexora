import { test, expect } from '@playwright/test';
import { preview } from '../../src/preview';
import { monthRange, today } from '../../src/money';
import type { Query, EntryView } from '../../src/types';

test('libro extenso: jornadas, legibilidad, foco y selección en ventanas adaptadas', async ({page}, info) => {
  const query: Query = {...monthRange(),text:'',boxes:[],kind:'',category:'',min_cents:'',max_cents:'',include_voided:false,show_empty:false};
  const book = preview(query);
  book.settings!.business = 'Osorio · Muestra de diseño';
  const older = query.from;
  const recent = today() === older ? query.to : today();
  book.entries = Array.from({length:1000},(_,i):EntryView=>({
    id:'visual-'+i,date:i<500?older:recent,position:i%500,
    kind:i%3===0?'expense':'other_income', concept:i%7===0?'Compra de material para mantenimiento y reposición de suministros del establecimiento con un concepto extenso':'Movimiento de muestra '+(i+1),cents:'12550',category:i%3===0?'Suministros':'',notes:'',boxes:[],allocations:[],allocated:false,voided:false,version:1,created_at:'',updated_at:'',balance_cents:String(45000+(i+1)*12550),query_cents:'12550',pending:false
  }));
  let balance = 45000n;
  book.days = [older,recent].map(date => {
    const opening = balance; let income = 0n; let outgoing = 0n;
    for (const e of book.entries.filter(e => e.date === date)) {
      if (e.kind === 'expense') outgoing += BigInt(e.cents); else income += BigInt(e.cents);
      balance += BigInt(e.cents) * (e.kind === 'expense' ? -1n : 1n);
      e.balance_cents = balance.toString();
    }
    return {date,opening_cents:opening.toString(),closing_cents:balance.toString(),income_cents:income.toString(),outgoing_cents:outgoing.toString(),adjustment_cents:'0',count:500};
  });
  book.totals.opening_cents = '45000'; book.totals.closing_cents = balance.toString();
  book.totals.income_cents = book.days.reduce((sum,d)=>sum+BigInt(d.income_cents),0n).toString();
  book.totals.outgoing_cents = book.days.reduce((sum,d)=>sum+BigInt(d.outgoing_cents),0n).toString();
  await page.route('**/bridge/get_book',route=>route.fulfill({json:book}));
  await page.setViewportSize({width:1366,height:768});
  await page.goto('/');
  await expect(page.locator('.movement-row')).toHaveCount(1000);
  await expect(page.locator('.day-group').first()).toHaveAttribute('class',/day-group/);
  const visible = await page.locator('.movement-row').evaluateAll(rows=>rows.filter(row=>{const r=row.getBoundingClientRect(),p=row.closest('.ledger-scroll')!.getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom}).length);
  await page.screenshot({path:info.outputPath("layout.png")});
  expect(visible).toBeGreaterThanOrEqual(5);
  await page.screenshot({path:info.outputPath('libro-1366.png')});
  await page.locator('.movement-row').first().getByRole('checkbox').check();
  await expect(page.getByRole('button',{name:'Revisar selección',exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('seleccion.png')});
  await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
  await page.locator('.movement-row').first().getByRole('button',{name:/Editar/}).focus();
  await page.screenshot({path:info.outputPath('alto-contraste.png')});
  await page.emulateMedia({forcedColors:'none'});
  await page.getByRole('button',{name:'Entrada',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'Nueva entrada'});
  await expect(dialog.getByRole('checkbox').first()).toBeFocused();
  await page.setViewportSize({width:900,height:640});
  await expect(dialog.getByRole('button',{name:'Guardar',exact:true})).toBeInViewport();
  await page.screenshot({path:info.outputPath('panel-estrecho.png')});
});
