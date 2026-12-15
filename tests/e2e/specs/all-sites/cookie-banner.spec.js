const { test, expect } = require("../../support/test");

test("Cookie banner is displayed on fist visit", async ({ page }) => {
    await page.goto("./");
    const banner = page.locator("#cookie-compliance-banner");
    await expect(banner).toBeVisible();

    await expect(banner.getByRole("heading")).toContainText("Cookies on");
    await expect(
    banner.getByRole("button", { name: "Accept analytics cookies", exact: true }),
    ).toBeVisible();
    await expect(
    banner.getByRole("button", { name: "Reject analytics cookies", exact: true }),
    ).toBeVisible();
    await expect(
    banner.getByRole("link", { name: "View cookies", exact: true }),
    ).toBeVisible();
});

test("View cookies link opens the cookie settings page", async ({ page }) => {
    await page.goto("./");
    await page.getByRole("link", { name: "View cookies", exact: true }).click();

    await expect(page).toHaveURL(/\/cookies\/?$/);
    await expect(page.locator("#cookie-settings-page")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cookies", exact: true })).toBeVisible();
});

test("Accepting analytics cookies saves consent cookie and hides the banner", async ({ page, context, site }) => {
    await page.goto("./");

    const banner = page.locator("#cookie-compliance-banner");
    await banner.getByRole("button", { name: "Accept analytics cookies", exact: true }).click();

    await expect(banner).toBeHidden();

    const consent = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "cookie_consent",
    );
    expect(consent?.value).toBe("granted");

    //check that the banner remains hidden after page reload
    await page.reload();
    await expect(banner).toBeHidden();
});

test("Rejecting analytics cookies saves 'denied' cookie and hides the banner", async ({ page, context, site }) => {
    await page.goto("./");

    const banner = page.locator("#cookie-compliance-banner");
    await banner.getByRole("button", { name: "Reject analytics cookies", exact: true }).click();

    await expect(banner).toBeHidden();

    const consent = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "cookie_consent",
    );
    expect(consent?.value).toBe("denied");

    //check that the banner remains hidden after page reload
    await page.reload();
    await expect(banner).toBeHidden();
});

//Navigate to the cookie settings page and change consent from accepted to rejected, 
// ensure that the GA cookie is removed and the banner remains hidden after changing consent

test("Changing consent from accepted to rejected from the cookie settings page", async ({ page, context, site }) => {
    await page.goto("./");
    
    // Accept cookies
    const banner = page.locator("#cookie-compliance-banner");
    await banner.getByRole("button", { name: "Accept analytics cookies", exact: true }).click();

    //use a dummy GA cookie to simulate existing consent
    await context.addCookies([{
    name: "_ga",
    value: "test-analytics-cookie",
    domain: new URL(site.url).hostname,
    path: "/",
    secure: true,
    }]);

    const gaCookie = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "_ga",
    );

    //check the GA cookie exists before changing consent
    expect(gaCookie?.value).toBe("test-analytics-cookie");

    // Navigate directly to the cookie settings page - no link is visible in the footer
    await page.goto("./cookies");

    
    //Select 'No' to reject Cookies
    await page.locator("label").getByText("No", { exact: true }).click();  
    await expect(page.getByRole("radio", { name: "  No ", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Save cookie settings", exact: true }).click();
    
    // check preference change
    const consent = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "cookie_consent",
    );
    expect(consent?.value).toBe("denied");

    //check that the GA cookie has been removed after rejecting analytics cookies
    const gaCookieAfter = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "_ga",
    );
    expect(gaCookieAfter).toBeUndefined();

    //check that the banner remains hidden after page reload
    await page.reload();
    await expect(banner).toBeHidden();
});

test("Changing consent from rejected to accepted from the cookie settings page", async ({ page, context, site }) => {

    await page.goto("./");

    // Reject cookies on first load
    const banner = page.locator("#cookie-compliance-banner");
    await banner.getByRole("button", { name: "Reject analytics cookies", exact: true }).click();

    // Navigate directly to the cookie settings page - no link is visible in the footer
    await page.goto("./cookies");

    //Check that the GA cookie is not set after rejecting cookies
    const cookies = await context.cookies(site.url);
    expect(cookies.some((cookie) => cookie.name === "_ga")).toBe(false);

    // Update to accept Cookies
    await page.locator("label").getByText("Yes", { exact: true }).click();  
    await expect(page.getByRole("radio", { name: "  Yes ", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Save cookie settings", exact: true }).click();


    // check cookie consent change
    const consent = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "cookie_consent",
    );
    expect(consent?.value).toBe("granted");

    //check that the banner remains hidden after page reload
    await page.reload();
    await expect(banner).toBeHidden();
});

test("Banner displays after clearing cookies", async ({page, context, site})=>{
    await page.goto("./");

    //set cookie consent, no need to set the GA cookie since
    // the banner depends on cookie_consent and not the GA cookie
    await context.addCookies([{
        name: "cookie_consent",
        value: "granted",
        domain: new URL(site.url).hostname,
        path: "/",
        secure: true,
        }]);

    // Confirm the banner is hidden with saved consent before clearing cookies.
    await page.reload();
    await expect(page.locator("#cookie-compliance-banner")).toBeHidden();

    // Clear all the cookies.
    await context.clearCookies();

    //reload the page to trigger the banner
    await page.reload();

    //check that the banner is displayed
    const banner = page.locator("#cookie-compliance-banner");
    await expect(banner).toBeVisible();


});

test("removing the consent cookie clears the GA cookie and displays the banner", async ({page, context, site}) =>{
    
    // Set initial cookie consent and GA cookie
    await context.addCookies([
        {
        name: "cookie_consent",
        value: "granted",
        domain: new URL(site.url).hostname,
        path: "/",
        secure: true,
        },
        {
        name: "_ga",
        value: "test-analytics-cookie",
        domain: new URL(site.url).hostname,
        path: "/",
        secure: true,
        },
    ]);
    // Navigate to the page to ensure cookies are set
    await page.goto("./");

    // Locate the banner element
    const banner = page.locator("#cookie-compliance-banner"); 
    await expect(banner).toBeHidden();

    
    //check that the cookies have been set
    const consentCookie = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "cookie_consent"
    );
    const gaCookie = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "_ga"
    );
    expect(consentCookie?.value).toBe("granted");
    expect(gaCookie?.value).toBe("test-analytics-cookie");

    // Remove the consent cookie
    await context.clearCookies({ name: "cookie_consent"});
    
     // Reload the page to trigger the banner
    await page.reload();


    // Ga cookies should be deleted  when the consent cookie is removed
    // Check that the GA cookie has been cleared
    const gaCookieAfter = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "_ga"
    );

    expect(gaCookieAfter).toBeUndefined();

    // Check that the banner is displayed after removing the consent cookie
    await expect(banner).toBeVisible();
}); 

// Browser is responsible for expiring cookies - not the cookie plugin. Test that the banner is displayed
// when the consent cookie has expired
test("Banner appears when the consent cookie has expired", async ({page, context, site})=>{
    
    // Set the consent cookie with an expiration date in the past - yesterday
    const yesterday = Math.floor(Date.now() / 1000) - (24*3600);
    await context.addCookies([{
        name: "cookie_consent",
        value: "granted",
        domain: new URL(site.url).hostname,
        path: "/",
        secure: true,
        expires: yesterday,
        }]);

    // Navigate to the homepage
    await page.goto("./");

    // Locate the banner element
    const banner = page.locator("#cookie-compliance-banner");

    // Check that the banner is displayed since the consent cookie has expired
    await expect(banner).toBeVisible();

    //check that the consent cookie has expired and is no longer present
    const consentCookieAfter = (await context.cookies(site.url)).find(
        (cookie) => cookie.name === "cookie_consent"
    );
    expect(consentCookieAfter).toBeUndefined();
});