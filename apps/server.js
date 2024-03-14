// NodeJS imports
import { fileURLToPath } from "url";
import path from "path";
import * as dotenv from 'dotenv' // see https://github.com/motdotla/dotenv#how-do-i-use-dotenv-with-import
dotenv.config()
import puppeteer from "puppeteer";
// import puppeteer from "puppeteer-extra";
import pluginStealth from "puppeteer-extra-plugin-stealth"

console.log("ReleaseName: ", process.env.RELEASENAME)

// External libraries
import Fastify from "fastify";
// import fetch from "node-fetch";

// Initialize variables that are no longer available by default in Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Require the fastify framework and instantiate it
const fastify = Fastify({
  // Set this to true for detailed logging
  logger: process.env.DEBUG,
  ignoreTrailingSlash: true,
  trustProxy: true
});

// Setup our static files
fastify.register(import("@fastify/static"), {
  root: path.join(__dirname, "public"),
  prefix: "/" // optional: default '/'
});

// fastify-formbody lets us parse incoming forms
fastify.register(import("@fastify/formbody"));

// fastify-cookie lets us handle cookies
fastify.register(import("@fastify/cookie"));

// Run the server and report out to the logs
fastify.listen(
  { port: 3000, host: "0.0.0.0" },
  function (err, address) {
    if (err) {
      console.error(err);
      process.exit(1);
    }
    console.log(`Your app is listening on ${address}`);
  }
);

/******************************************
 * Client - Get Runtime Details
 * Endpoint to pass deployed environment data to the client
 *****************************************/
fastify.get("/getRuntimeDetails", (req, res) => {
    const details = {releaseName: process.env.RELEASENAME}
    console.log("Sending: ", details)
    res.send(details)
})

/******************************************
 * Bot Script - Trigger for P1 Protect demonstration
 * Client app (/bot) calls for Puppeteer script to be executed against Facile
 *****************************************/
fastify.post("/protect/attack/:action", (req, res) =>{
  
  let message=""

  switch (req.params.action){
    case "login":
      (async () => {
        const browser = await puppeteer.launch({
          headless: "new",
          args: [
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-setuid-sandbox"
          ]
        });
        const p = await browser.newPage();
        console.log("Attempting Login with: ", req.body.username)
        try {
          await p.goto("https://"+process.env.RELEASENAME+".ping-devops.com/idp/startSSO.ping?PartnerSpId=Sample-SAML");
          console.log("Start URL: ", p.url())

          const usernameInput = await p.waitForSelector('input[id="username"]');
          await usernameInput.type(req.body.username);
          const passwordInput = await p.waitForSelector('input[id="password"]');
          await passwordInput.type(req.body.password);

          await Promise.all([
            p.click('#signOnButton'),
            // Look out for a Decoder NavBar element
            p.waitForSelector('#navRight', { timeout: 5000 })
          ]);

          message = "SUCCESS"

        } catch (error) {
            // Didn't get to Decoder
            console.log("URL: ", p.url())
            message = "FAILED"
        }
          
        console.log("Final URL: ", p.url())

        const screenshotData = await p.screenshot({
          format: "png",
          encoding: 'base64'
        });
      
        res.send({screenshot: screenshotData, action: req.params.action, message: message})

        await browser.close();
      })();
      break
    case "register":
      (async () => {
        const browser = await puppeteer.launch({
          headless: "new",
          // headless: false,
          args: [
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-setuid-sandbox"
          ]
        });
        const p = await browser.newPage();

        // Grab 1 random user data from random.me
        const userData = await fetch("https://randomuser.me/api?password=special,upper,lower,number").then(res => res.json()).then(user => {return user.results[0]})
        console.log("Attempting Registration: ", userData.login.username)

        try {
          await p.goto("https://"+process.env.RELEASENAME+".ping-devops.com/idp/startSSO.ping?PartnerSpId=Sample-SAML");
          console.log("Start URL: ", p.url())

          p.click('#registrationLink');

          await p.waitForSelector('input[id="firstName"]')

          await p.type('input[id="firstName"]', userData.name.first);
          await p.type('input[id="lastName"]', userData.name.last);
          await p.type('input[id="fullName"]', userData.name.first + " " + userData.name.last);
          await p.type('input[id="email"]', userData.email);
          await p.type('input[id="phoneNumber"]', userData.cell)
          await p.type('input[id="username"]', userData.login.username)
          await p.type('input[id="password"]', userData.login.password)


          await Promise.all([
            p.click('#signUpButton'),
            // Post Registration - Session should be established and you're in Decoder
            p.waitForSelector('#navRight', { timeout: 5000 })
          ]);

          message = "SUCCESS"

        } catch (error) {
          console.log("URL: ", p.url())
          message = "FAILED"
        }

        const screenshotData = await p.screenshot({
          format: "png",
          encoding: 'base64'
        });

        console.log("Final URL: ", p.url())
        res.send({screenshot: screenshotData, action: req.params.action, message: message})

        await browser.close();
    })();
  }
})