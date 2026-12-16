SET NOCOUNT ON;
SET XACT_ABORT ON;
USE QPTreasureDB;
BEGIN TRY
 IF @uid IS NULL OR @uid<=0 THROW 51001,'invalid member',1;
 IF @op NOT IN ('open','state') THROW 51001,'invalid operation',1;
 IF @op='open' AND (@ref IS NULL OR LEN(@ref)<>32 OR LEFT(@ref,2)<>'BA' OR SUBSTRING(@ref,3,30) COLLATE Latin1_General_BIN2 LIKE '%[^a-f0-9]%') THROW 51001,'invalid order',1;
 BEGIN TRANSACTION;
 DECLARE @lock int,@resource nvarchar(128)=CONCAT(N'ExampleWalletLock:',@uid);
 EXEC @lock=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=2500;
 IF @lock<0 THROW 51000,'wallet busy',1;
 DECLARE @balance bigint,@current varchar(32),@latest varchar(32),@matched int,@held bigint;
 SELECT @balance=Score FROM dbo.ExampleWallet WITH(UPDLOCK,HOLDLOCK) WHERE UserID=@uid;
 IF @balance IS NULL THROW 51000,'wallet missing',1;
 SELECT TOP(1) @current=TransferNo FROM dbo.ExampleTransfer WITH(UPDLOCK,HOLDLOCK)
 WHERE UserID=@uid AND ApiCode='EXAMPLE_HALL' AND Direction=1 AND Status<>1;
 SELECT TOP(1) @latest=TransferNo FROM dbo.ExampleTransfer
 WHERE UserID=@uid AND ApiCode='EXAMPLE_HALL' AND Direction=1 AND Status=1 ORDER BY UpdatedAt DESC,TransferNo DESC;
 IF @op='open' BEGIN
   IF EXISTS(SELECT 1 FROM dbo.ExampleTransfer WHERE TransferNo=@ref AND UserID=@uid AND ApiCode='EXAMPLE_HALL' AND Status=1)
     THROW 51001,'attempt already closed',1;
   IF @current IS NULL BEGIN
     IF ISNULL(@latest,'')<>@previous THROW 51002,'stale entry click',1;
     SET @held=(@balance/100)*100;
     IF @held<100 OR EXISTS(SELECT 1 FROM dbo.ExampleTransfer WHERE UserID=@uid AND Direction=1 AND Status IN (0,3))
       THROW 51003,'balance changed or another transfer is active',1;
     INSERT dbo.ExampleTransfer(TransferNo,UserID,ApiCode,Direction,EntryPoints,Score,Status)
       VALUES(@ref,@uid,'EXAMPLE_HALL',1,@held/100,@held,0);
     UPDATE dbo.ExampleWallet SET Score=Score-@held WHERE UserID=@uid AND Score=@balance;
     IF @@ROWCOUNT<>1 THROW 51003,'wallet changed',1;
     INSERT ExampleLedger.dbo.ChannelEntries(ChannelID,AID,UserID,Atype,Score,Remark)
       VALUES(0,0,@uid,110,-@held,N'BJHK:'+@ref);
     INSERT ExampleAudit.dbo.BalanceChanges(UserID,SwapScore,Score,Insure,OptType,ClientIP,OrderID,Note)
       SELECT UserID,-@held,Score,InsureScore,113,'',@ref,N'海外百家乐 原单锁款' FROM dbo.ExampleWallet WHERE UserID=@uid;
     SET @current=@ref;
   END
 END
 SELECT @balance=Score FROM dbo.ExampleWallet WHERE UserID=@uid;
 SELECT @held=Score FROM dbo.ExampleTransfer WHERE TransferNo=@current AND UserID=@uid AND ApiCode='EXAMPLE_HALL';
 COMMIT;
 SELECT @balance balance,@current active,@latest latest,COALESCE(@held,0) held;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH
