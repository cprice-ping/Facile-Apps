// Load and invoke the Widget
async function load() {
  const runtime = await fetch("/getRuntimeDetails").then(res => res.json())
      
      var authnWidget = new PfAuthnWidget(
        'https://'+runtime.releaseName+'.ping-devops.com',
        { divId: "authnwidget", logo: "https://cdn.glitch.com/a766be66-dd8a-4fa9-adb0-382568f98cae%2FPingIdentity-logo.png?v=1619110029434", deviceProfileScript: '/assets/scripts/pingone-risk-profiling-signals-sdk.js' }
      );
      var config = {
        client_id: "PingRedirectless",
        response_type: "code",
        scope: ['openid', 'profile', 'email', 'address', 'phone'],
        nonce: Math.floor((Math.random()) * 0x100000).toString(16),
        onAuthorizationSuccess: function(response) {
          let accessToken = response.access_token
          let idToken = response.id_token
          
          let tokenElement = document.getElementById("tokenDisplay");
          document.getElementById('accessToken').innerHTML = "<code>" + JSON.stringify(jwt_decode(accessToken), null, 2) + "</code>"
          document.getElementById('idToken').innerHTML = "<code>" + JSON.stringify(jwt_decode(idToken), null, 2) + "</code>"
          document.getElementById("tokenDisplay").classList.remove("d-none");
          document.getElementById("authnwidget").classList.add("d-none");
        }
      };
      authnWidget.initRedirectless(config);
  }

window.onload = load;

function showUserCard(idToken){
    console.log(idToken)
    
    let _headerHtml="Welcome " + idToken.given_name
    //_headerHtml += '<span><a id=#myAcctBtn class="btn btn-outline-success btn-sm float-end"  href="https://apps.pingone.com/62f52603-fe86-46b5-8d87-a3450c83be84/myaccount/?login_hint='+idToken.preferred_username+'" target="_blank"/>'+idToken.preferred_username+'</a></span>'
    _headerHtml += '<span><a id=#myAcctBtn class="btn btn-outline-success btn-sm float-end" href="https://'+_releaseName+'.ping-devops.com/idp/startSLO.ping" />Logoff' 
    
    document.getElementById("userInfoHeader").innerHTML=_headerHtml
    
    let _userHtml = "This is a demonstration of the PingFederate Authentication Widget with an OIDC Redirectless integration"
    
    document.getElementById("userInfoDetails").innerHTML=_userHtml
    document.getElementById("idTokenBody").innerText=JSON.stringify(idToken, null, 2)
    document.getElementById("userAuthN").classList.remove("d-none")
  }
  