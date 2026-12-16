<%@ WebHandler Language="C#" Class="B002Settle" %>
using System;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web;
using System.Web.Script.Serialization;

public sealed class B002Settle : IHttpHandler {
    public bool IsReusable { get { return false; } }
    static string Hex(byte[] bytes) { return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant(); }
    static bool FromTlsGateway(HttpContext ctx) {
        var req=ctx.Request;
        if(req.IsSecureConnection)return true;
        if(req.ServerVariables["REMOTE_ADDR"]!="192.0.2.81" || req.Headers["X-Forwarded-Proto"]!="https")return false;
        var parts=(req.Headers["X-B002-Edge"]??"").Split('.');
        long stamp;
        if(parts.Length!=2 || !Regex.IsMatch(parts[0],@"\A[0-9]{10}\z") || !long.TryParse(parts[0],out stamp))return false;
        long now=(DateTime.UtcNow.Ticks-621355968000000000L)/TimeSpan.TicksPerSecond;
        if(stamp<now-60 || stamp>now+10)return false;
        byte[] proof;
        try { proof=Convert.FromBase64String(parts[1]); }catch(FormatException){return false;}
        using(var rsa=new RSACryptoServiceProvider(new CspParameters(24))){
            rsa.PersistKeyInCsp=false;
            rsa.FromXmlString(File.ReadAllText(ctx.Server.MapPath("~/App_Data/b002-edge-verifier.xml")));
            var message="B002Settle/v1\n"+parts[0]+"\n"+req.Headers["X-B002-Signature"];
            return proof.Length==rsa.KeySize/8 && rsa.VerifyData(Encoding.ASCII.GetBytes(message),"SHA256",proof);
        }
    }
    static bool Amount(Dictionary<string,object> data,string field,out long value) {
        object item;
        value=0;
        if(!data.TryGetValue(field,out item) || !(item is int || item is long))return false;
        value=Convert.ToInt64(item);
        return true;
    }
    // Only an explicit refusal should end the session. A failed identity lookup
    // must block this request while allowing the same order to be checked again.
    static int IdentityFailure(HttpStatusCode status) {
        return status==HttpStatusCode.Unauthorized || status==HttpStatusCode.Forbidden ? 403 : 503;
    }
    static int VerifyMember(HttpWebRequest check, string member, JavaScriptSerializer js) {
        try {
            using(var r=(HttpWebResponse)check.GetResponse()){
                if(r.StatusCode!=HttpStatusCode.OK)return IdentityFailure(r.StatusCode);
                using(var stream=new StreamReader(r.GetResponseStream())){
                    var status=js.Deserialize<Dictionary<string,object>>(stream.ReadToEnd());
                    object uid,environment,walletMode;
                    if(status==null || !status.TryGetValue("memberId",out uid) || uid==null ||
                       !status.TryGetValue("environment",out environment) || environment==null ||
                       !status.TryGetValue("walletMode",out walletMode) || walletMode==null)return 503;
                    if(Convert.ToString(uid)!=member || !Object.Equals(environment,"production") ||
                       !Object.Equals(walletMode,"company"))return 403;
                    return 200;
                }
            }
        }catch(WebException e){
            using(var response=e.Response as HttpWebResponse){
                return response==null ? 503 : IdentityFailure(response.StatusCode);
            }
        }catch(IOException){return 503;}
        catch(ArgumentException){return 503;}
        catch(InvalidOperationException){return 503;}
        catch(FormatException){return 503;}
        catch(OverflowException){return 503;}
    }
    static void Order(HttpContext ctx, Dictionary<string,object> d, JavaScriptSerializer js, bool hall=false) {
        var member=hall ? Convert.ToString(d["member"]) : "900000001";
        int uidValue;
        if(!Int32.TryParse(member,out uidValue) || uidValue<=0 || uidValue.ToString()!=member){ctx.Response.StatusCode=400;return;}
        var orderPattern=hall ? @"\ABA[0-9a-f]{30}\z" : @"\ABH[0-9a-f]{30}\z";
        var op=Convert.ToString(d["op"]);var reference=Convert.ToString(d["ref"]);var previous=Convert.ToString(d["previous"]);
        var token=ctx.Request.Headers["Token"];
        if((op!="open" && op!="state") || (op=="open" && !Regex.IsMatch(reference,orderPattern))
           || (previous!="" && !Regex.IsMatch(previous,orderPattern)) ||
           String.IsNullOrEmpty(token) || token.Length>1024){ctx.Response.StatusCode=400;return;}
        using(var hash=SHA256.Create()){
            if(!Object.Equals(d["tokenDigest"],Hex(hash.ComputeHash(Encoding.UTF8.GetBytes(token))))){ctx.Response.StatusCode=403;return;}
        }
        var check=(HttpWebRequest)WebRequest.Create("https://identity.example.invalid/member/status");
        check.Proxy=null;check.AllowAutoRedirect=false;check.Timeout=4500;check.ReadWriteTimeout=4500;
        check.Headers["UserId"]=member;check.Headers["Token"]=token;
        int identity=VerifyMember(check,member,js);
        if(identity!=200){ctx.Response.StatusCode=identity;return;}
        using(var conn=new SqlConnection(Game.Facade.TreasureFacade.GetTreasureConnectionString()))
        using(var cmd=conn.CreateCommand()){
            cmd.CommandText=File.ReadAllText(ctx.Server.MapPath(hall?"~/App_Data/hall-company-open.sql":"~/App_Data/b002-company-open-flex.sql"));
            if(hall)cmd.Parameters.Add("@uid",SqlDbType.Int).Value=uidValue;
            cmd.Parameters.Add("@op",SqlDbType.VarChar,12).Value=op;
            cmd.Parameters.Add("@ref",SqlDbType.VarChar,32).Value=reference;
            cmd.Parameters.Add("@previous",SqlDbType.VarChar,32).Value=previous;
            conn.Open();
            using(var rows=cmd.ExecuteReader()){
                if(!rows.Read()){ctx.Response.StatusCode=503;return;}
                ctx.Response.Write(js.Serialize(new {member=member,balance=rows["balance"],held=rows["held"],active=Convert.ToString(rows["active"]),latest=Convert.ToString(rows["latest"])}));
            }
        }
    }
    public void ProcessRequest(HttpContext ctx) {
        var req=ctx.Request;var res=ctx.Response;
        res.Cache.SetNoStore();res.TrySkipIisCustomErrors=true;res.ContentType="application/json";
        if(req.HttpMethod!="POST"){res.StatusCode=405;return;}
        if(!FromTlsGateway(ctx)){res.StatusCode=403;return;}
        if(req.ContentLength<=0 || req.ContentLength>8192){res.StatusCode=400;return;}
        var keyPath=ctx.Server.MapPath("~/App_Data/b002-verifier.xml");
        if(!File.Exists(keyPath)){res.StatusCode=503;return;}
        byte[] raw=new byte[req.ContentLength];
        for(int offset=0;offset<raw.Length;){
            int n=req.InputStream.Read(raw,offset,raw.Length-offset);
            if(n==0){res.StatusCode=400;return;}offset+=n;
        }
        byte[] signature;
        try {signature=Convert.FromBase64String(req.Headers["X-B002-Signature"]??"");}
        catch(FormatException){res.StatusCode=403;return;}
        using(var rsa=new RSACryptoServiceProvider(new CspParameters(24))){
            rsa.PersistKeyInCsp=false;
            rsa.FromXmlString(File.ReadAllText(keyPath));
            if(signature.Length!=rsa.KeySize/8 || !rsa.VerifyData(raw,"SHA256",signature)){res.StatusCode=403;return;}
        }
        var js=new JavaScriptSerializer();
        try {
            var data=js.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(raw));
            int hallUser=0;
            bool hall=data!=null && Object.Equals(data["version"],2) && Object.Equals(data["ledger"],"company")
                && Object.Equals(data["region"],"overseas") && data["member"] is string
                && Int32.TryParse((string)data["member"],out hallUser) && hallUser>0 && hallUser.ToString()==(string)data["member"];
            // Hall v2 uses the verified company member identity.
            if(hall && data.ContainsKey("op")){Order(ctx,data,js,true);return;}
            if(data!=null && data.ContainsKey("op") && Object.Equals(data["version"],1) &&
               Object.Equals(data["ledger"],"company") && Object.Equals(data["region"],"overseas") &&
               Object.Equals(data["member"],"900000001") && Object.Equals(data["table"],"B002")){
                Order(ctx,data,js);return;
            }
            long held,stake,payout,returned;
            if(data==null || (!hall && (!Object.Equals(data["version"],1) || !Object.Equals(data["ledger"],"company")
                || !Object.Equals(data["region"],"overseas") || !Object.Equals(data["member"],"900000001")
                || !Object.Equals(data["table"],"B002"))) || !(data["ref"] is string)
                || !Regex.IsMatch((string)data["ref"],hall?@"\ABA[0-9a-f]{30}\z":@"\ABH[0-9a-f]{30}\z")
                || !Amount(data,"held",out held) || held<100 || held%100!=0 || !Amount(data,"stake",out stake)
                || !Amount(data,"payout",out payout) || !Amount(data,"returned",out returned)){
                res.StatusCode=400;return;
            }
            using(var conn=new SqlConnection(Game.Facade.TreasureFacade.GetTreasureConnectionString()))
            using(var cmd=conn.CreateCommand())
            using(var hash=SHA256.Create()){
                cmd.CommandText=File.ReadAllText(ctx.Server.MapPath(hall?"~/App_Data/hall-company-settle.sql":"~/App_Data/b002-company-settle-flex.sql"));
                cmd.Parameters.Add("@ref",SqlDbType.VarChar,32).Value=data["ref"];
                if(hall)cmd.Parameters.Add("@uid",SqlDbType.Int).Value=hallUser;
                cmd.Parameters.Add("@digest",SqlDbType.VarChar,64).Value=Hex(hash.ComputeHash(raw));
                cmd.Parameters.Add("@signedHeld",SqlDbType.BigInt).Value=held;
                cmd.Parameters.Add("@stake",SqlDbType.BigInt).Value=stake;
                cmd.Parameters.Add("@payout",SqlDbType.BigInt).Value=payout;
                cmd.Parameters.Add("@returned",SqlDbType.BigInt).Value=returned;
                conn.Open();
                using(var rows=cmd.ExecuteReader()){
                    if(!rows.Read()){res.StatusCode=503;return;}
                    res.Write(js.Serialize(new {originalOrder=rows["originalOrder"],receiptId=rows["receiptId"],
                        returnedMinor=rows["returnedMinor"],availableMinor=rows["availableMinor"]}));
                }
            }
        }catch(KeyNotFoundException){res.StatusCode=400;}
        catch(ArgumentException){res.StatusCode=400;}
        catch(SqlException e){res.StatusCode=e.Number>=51000 && e.Number<=51009 ? 409 : 503;}
    }
}
