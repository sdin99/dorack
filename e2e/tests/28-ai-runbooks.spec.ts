import { test, expect, login } from "./fixtures.js";

test("preview a live saved draft from settings without authorizing any AI client", async ({page}) => {
  await page.addInitScript(()=>localStorage.setItem("dorack-lang","ko"));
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
    await page.getByTestId("ai-claude").click();
    await page.getByTestId("ai-before").locator("summary").click();
    await page.getByTestId("ai-books").click();
    const get=(id:string)=>page.getByTestId("books-"+id);
    await expect(get("preview")).toBeDisabled();
    await expect(get("edit-direct")).toBeDisabled();
    await expect(get("panel")).toContainText("읽기가 꺼져 있으면");
    await get("read").click();
    await get("edit-propose").click();
    await get("create-direct").click();
    await expect(get("panel")).toContainText("AI 앱이 쓰기 전에 확인");
    await expect(get("panel")).toContainText("새 런북을 검색하려면");
    const auto = get("panel").getByRole("switch").last();
    await auto.check();
    await expect(get("panel")).not.toContainText("새 런북을 검색하려면");
    await auto.uncheck();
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

test("configure a connected client, invalidate a preview, reauthenticate and disable books",async({page,isMobile})=>{
  await page.addInitScript(()=>localStorage.setItem("dorack-lang","en"));
  await login(page);
  const link = {id:"test-link",mine:true,maker:"admin",books:true,app:"Claude",uids:["node"],expires:new Date(Date.now()+60000).toISOString()};
  let policy: any = null;
  let saved: any;
  let decisions = 0;
  const edit = {id:"edit-1",kind:"edit",state:"pending",current:true,created:new Date().toISOString(),
    title:"Usage guide",original:"Old step",replacement:"New step"};
  await page.route("**/api/ai",route=>route.fulfill({json:{endpoint:"https://mcp.example.com/mcp",rows:[link]}}));
  await page.route("**/api/ai/books*",route=>{
    const path = new URL(route.request().url()).pathname;
    const data = route.request().postDataJSON();
    if(path.endsWith("/books-preview")) return route.fulfill({json:{proof:"preview",docs:[]}});
    if(path.endsWith("/books-apply")) { saved = data; policy = data.policy; }
    if(path.endsWith("/books-review")) {
      decisions++;
      return route.fulfill({status:409,json:{error:"changed"}});
    }
    if(path.endsWith("/books-off")) policy=null;
    return route.fulfill({json:{revision:"one",nodes:[{name:"Demo",uid:"node"}],active:true,history:policy ? [edit] : [],policy}});
  });
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-add").click();
  await page.getByTestId("ai-claude").click();
  await page.getByTestId("ai-book-url").click();
  await expect(page.getByTestId("ai-connect")).toContainText("Your AI app may still ask for confirmation");
  await expect(page.getByTestId("ai-connect")).toContainText("https://mcp.example.com/mcp/runbooks");
  const back = isMobile ? page.locator(".settings-subpage button") :
    page.getByTestId("ai-connect").locator(".nc-back");
  for (const to of [/Add connection/, /AI connections/]) {
    await expect(back).toHaveText(to);
    await back.click();
  }
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-books").click();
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
  await expect(get("panel").getByRole("status")).toContainText("Refresh the tool list");
  await get("panel").locator(".ab-history summary").click();
  const approve = get("panel").getByRole("button",{name:/Accept and save/});
  await approve.click();
  await approve.click();
  await expect(get("panel").getByRole("alert")).toContainText("check AI change history");
  await expect(approve).toHaveText("Accept and save");
  await approve.click();
  await expect(approve).toContainText("Confirm");
  expect(decisions).toBe(1);
  await get("panel").locator(".ab-history").getByRole("button",{name:"Refresh"}).click();
  await expect(get("panel").getByRole("alert")).toHaveCount(0);
  await expect(approve).toHaveText("Accept and save");
  await get("panel").locator(".mc-danger").click();
  await expect(get("read")).not.toBeChecked();
});
