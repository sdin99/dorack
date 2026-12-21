import { test, expect, login } from "./fixtures.js";

test("preview a live saved draft from settings without authorizing any AI client", async ({page}) => {
  await page.addInitScript(()=>localStorage.setItem("sorack-lang","ko"));
  await login(page);
  const mark = "books-"+Date.now();
  const node = await page.request.post("/api/nodes",{data:{id:mark,name:mark,type:"vm"}});
  expect(node.status()).toBe(201);
  const book = await page.request.post("/api/runbooks",{data:{title:"Usage guide",nodeRefs:[mark],
    markdown:"Observe the queue.\n\n~~~\nprivate-code\n~~~"}});
  expect(book.status()).toBe(201);
  const path = "/api/runbooks/"+(await book.json()).id;
  try {
    await page.goto("/settings/mcp");
    await page.getByTestId("ai-books").click();
    const get=(id:string)=>page.getByTestId("books-"+id);
    await expect(get("preview")).toBeDisabled();
    await expect(get("edit-direct")).toBeDisabled();
    await get("read").click();
    await get("edit-propose").click();
    await get("create-direct").click();
    await get("panel").getByRole("searchbox").fill(mark);
    await get("add").click();
    await get("preview").click();
    await expect(get("review")).toContainText("Usage guide");
    await get("review").locator("summary").first().click();
    await expect(get("review")).toContainText("Observe the queue.");
    await expect(get("review")).not.toContainText("private-code");
    await get("review").getByRole("checkbox").check();
    await expect(get("review").locator("h3")).toContainText("0");
    await expect(get("apply")).toHaveCount(0);
    expect(await get("panel").evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      el.getBoundingClientRect().right<=window.innerWidth+1)).toBeTruthy();
    await page.goto(path.replace("/api/","/"));
    await page.getByTestId("runbook-versions").click();
    await expect(page.getByTestId("version-dialog")).toBeVisible();
    await expect(page.getByTestId("version-choose")).toHaveCount(0);
  } finally {
    await page.request.delete(path);
    await page.request.delete("/api/nodes/"+mark);
  }
});

test("configure a connected client, invalidate a preview, reauthenticate and disable books",async({page})=>{
  await page.addInitScript(()=>localStorage.setItem("sorack-lang","en"));
  await login(page);
  const link = {id:"test-link",books:true,app:"Claude",uids:["node"],expires:new Date(Date.now()+60000).toISOString()};
  let policy: any = null;
  let saved: any;
  await page.route("**/api/ai",route=>route.fulfill({json:{endpoint:"https://mcp.example.com/mcp",rows:[link]}}));
  await page.route("**/api/ai/books*",route=>{
    const path = new URL(route.request().url()).pathname;
    const data = route.request().postDataJSON();
    if(path.endsWith("/books-preview")) return route.fulfill({json:{proof:"preview",docs:[]}});
    if(path.endsWith("/books-apply")) { saved = data; policy = data.policy; }
    if(path.endsWith("/books-off")) policy=null;
    return route.fulfill({json:{revision:"one",nodes:[{name:"Demo",uid:"node"}],active:true,history:[],policy}});
  });
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-codex").click();
  await page.getByTestId("ai-book-url").click();
  await expect(page.getByTestId("ai-connect")).toContainText("https://mcp.example.com/mcp/runbooks");
  await page.getByTestId("ai-connect").locator(".ai-buttons button").first().click();
  await page.getByTestId("ai-books").click();
  const get=(id:string)=>page.getByTestId("books-"+id);
  await get("read").click();
  await get("preview").click();
  await expect(get("apply")).toBeDisabled();
  await get("edit-direct").click();
  await expect(get("apply")).toHaveCount(0);
  await get("preview").click();
  await get("panel").locator('input[type="password"]').fill("test-only");
  await get("apply").click();
  await expect(get("panel").locator(".mc-danger")).toBeVisible();
  expect(saved).toMatchObject({id:link.id,revision:"one",proof:"preview",policy:{
    read:true,auto:false,edit:"direct",create:"off",uids:["node"]
  }});
  await get("panel").locator(".mc-danger").click();
  await expect(get("read")).not.toBeChecked();
});
